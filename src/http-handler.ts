/**
 * Request handler for the hosted endpoint (Streamable HTTP, stateless).
 *
 * Kept apart from http.ts, which only binds the port, so the behavior suite can run the
 * handler in-process: the error boundary, the health check, the OpenAI domain check, and the
 * two documents for a reader, the front page at / and the same facts at /llms.txt.
 * Our tools are pure read-only knowledge lookups; each request gets its own MCP server.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "./server.js";
import { MAX_REQUEST_BODY_BYTES, SERVER_VERSION } from "./constants.js";
import { frontPageHeaders, frontPageHtml, llmsText } from "./site/front-page.js";
import { OG_IMAGE_JPEG, OG_IMAGE_PATH } from "./site/og-image.js";

let ogImage: Buffer | undefined;

/** Where OpenAI's plugin directory checks domain control (developers.openai.com/plugins/deploy/submission). */
export const OPENAI_CHALLENGE_PATH = "/.well-known/openai-apps-challenge";

export interface RequestHandlerOptions {
  /** Builds the MCP server for one request; injectable so a test can force a failure. */
  createMcpServer?: () => McpServer;
  /** Receives the one log line a failed request writes; injectable so a test can read it. */
  logError?: (line: string) => void;
}

/** A document for a reader: the body on GET, the same headers without it on HEAD. */
function sendPage(req: IncomingMessage, res: ServerResponse, body: string, headers: Record<string, string>): void {
  res.writeHead(200, { ...headers, "Content-Length": String(Buffer.byteLength(body)) });
  res.end(req.method === "HEAD" ? undefined : body);
}

export function createRequestHandler(options: RequestHandlerOptions = {}) {
  const buildServer = options.createMcpServer ?? createServer;
  const logError = options.logError ?? ((line: string) => console.error(line));

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // CORS headers for browser-based MCP clients
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, mcp-session-id, MCP-Protocol-Version, Last-Event-ID");
    res.setHeader("Access-Control-Expose-Headers", "mcp-session-id");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    // Health check
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", server: "lexbeam-eu-ai-act-mcp", version: SERVER_VERSION }));
      return;
    }

    // OpenAI domain verification: the token OpenAI's submission form shows, set on the host as
    // OPENAI_APPS_CHALLENGE. Without it the path is unknown like any other and answers 404.
    if (req.method === "GET" && req.url === OPENAI_CHALLENGE_PATH) {
      const token = process.env.OPENAI_APPS_CHALLENGE?.trim();
      if (token) {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(token);
        return;
      }
    }

    // The documents for a reader instead of a tool call: the front page, the same facts as plain text and the image
    // that link previews show. Only these paths are new; a query string is ignored, every other unknown path still
    // answers 404.
    const path = (req.url ?? "/").split("?")[0];
    if ((req.method === "GET" || req.method === "HEAD") && path === "/") {
      sendPage(req, res, frontPageHtml(), frontPageHeaders());
      return;
    }
    if ((req.method === "GET" || req.method === "HEAD") && path === "/llms.txt") {
      sendPage(req, res, llmsText(), {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      });
      return;
    }
    if ((req.method === "GET" || req.method === "HEAD") && path === OG_IMAGE_PATH) {
      ogImage ??= Buffer.from(OG_IMAGE_JPEG, "base64");
      res.writeHead(200, {
        "Content-Type": "image/jpeg",
        "Content-Length": String(ogImage.length),
        "Cache-Control": "public, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : ogImage);
      return;
    }

    // MCP endpoint
    if (req.url === "/mcp") {
      // Stateless: nothing is ever pushed, so a GET stream would only sit idle. The official SDK
      // client opens one after initialize and then stalled on its next POST against the hosted
      // endpoint. Every method but POST answers 405, which the Streamable HTTP spec allows.
      if (req.method !== "POST") {
        res.writeHead(405, { "Content-Type": "application/json", Allow: "POST, OPTIONS" });
        res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed. Use POST." }, id: null }));
        return;
      }
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined, // stateless
        // A larger body answers 413 before anything is parsed; the SDK default is 4 MiB.
        maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
      });
      const server = buildServer();
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res);
      return;
    }

    // Fallback
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found. Use /mcp for the MCP endpoint or /health for status." }));
  }

  // Error boundary: a request that throws answers 500 and the process keeps serving. Without it,
  // the rejected promise of the async handler ended the process. The log line names the error
  // type only, never its message, because a message can quote submitted input.
  return (req: IncomingMessage, res: ServerResponse): void => {
    handle(req, res).catch((error: unknown) => {
      const kind = error instanceof Error ? error.name : typeof error;
      logError(`[eu-ai-act-mcp] request failed: ${kind}`);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Internal error. The request was not processed." }));
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  };
}
