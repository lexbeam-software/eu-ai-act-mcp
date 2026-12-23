// A real local MCP client. The example uses only the synthetic profile shipped with this repository.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const profile = JSON.parse(readFileSync(new URL("../examples/assessment-minimal.json", import.meta.url), "utf8"));
const client = new Client({ name: "lexbeam-local-demo", version: "1.0.0" });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
});

try {
  await client.connect(transport);
  const response = await client.callTool({ name: "euaiact_assess_system", arguments: profile });
  if (response.isError || !response.structuredContent) {
    throw new Error(response.content.find((part) => part.type === "text")?.text ?? "No assessment returned");
  }
  const result = response.structuredContent;
  const classification = result.legal_classification;
  console.log("Synthetic example • " + profile.identity.system_name.value);
  console.log(profile.intended_use.intended_purpose.value);
  console.log("\nClassification: " + classification.status);
  console.log("Routes: " + (classification.routes.map(({ route }) => route).join(", ") || "none identified"));
  const groups = result.impact.relevant_affected_groups.map(({ label }) => label);
  console.log("Affected groups: " + (groups.join(", ") || "unspecified"));
  console.log("Impact categories: " + (result.impact.inherent_impact?.categories.join(", ") || "unspecified"));
  console.log("Implementation readiness: " + result.implementation_readiness.readiness_state);
  for (const fact of result.missing_facts) console.log("Open question: " + fact.question);
  console.log("\nLimitations");
  for (const limit of classification.limitations) console.log("- " + limit);
  for (const call of result.recommended_next_calls) console.log("\nSuggested call: " + call.tool_name + "\n" + call.reason);
} finally {
  await client.close();
}
