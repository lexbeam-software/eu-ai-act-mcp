// Direct function tests for the EU AI Act MCP server.
// Run `npm run build` first so dist/ is up to date.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { classifyInputSchema } from "./dist/schemas/classify.js";
import { obligationsInputSchema } from "./dist/schemas/obligations.js";
import { penaltiesInputSchema } from "./dist/schemas/penalties.js";
import { faqInputSchema } from "./dist/schemas/faq.js";
import { deadlinesInputSchema } from "./dist/schemas/deadlines.js";
import { articleInputSchema } from "./dist/schemas/article.js";
import { gpaiSystemicInputSchema } from "./dist/schemas/gpai-systemic.js";
import { art6ExceptionInputSchema } from "./dist/schemas/art6.js";
import { annexIvInputSchema } from "./dist/schemas/annex-iv.js";
import { scoreKeywordMatch, calculateKeywordOverlap, findBestMatch } from "./dist/utils/matching.js";
import { SERVER_VERSION } from "./dist/constants.js";
import { prohibitedPractices, annexIIICategories, transparencyTriggers, decisiveSingleWordKeywords } from "./dist/knowledge/annex-iii.js";
import {
  getMilestonesWithDaysRemaining,
  digitalOmnibus,
  digitalOmnibusPack,
  omnibusEnactment,
  isOmnibusEnacted,
  resolveOmnibusStatus,
  buildOmnibusSummary,
  getOperativeHighRiskDates,
  getOperativeMilestones,
  getEffectiveSourceRegistry,
} from "./dist/knowledge/deadlines.js";
import { sourceRegistry, SOURCE_STATUS_LABELS, isEnacted } from "./dist/knowledge/sources.js";
import {
  providerHighRiskObligations,
  deployerHighRiskObligations,
  limitedRiskTransparencyObligations,
  providerLimitedRiskTransparencyObligations,
  deployerLimitedRiskTransparencyObligations,
  providerGPAIObligations,
  universalObligations,
} from "./dist/knowledge/obligations.js";
import { calculateMaxFine, getPenaltyTier, penaltyFramework } from "./dist/knowledge/penalties.js";
import { faqDatabase } from "./dist/knowledge/faq-database.js";
import { articles, findArticle } from "./dist/knowledge/articles.js";
import { annexIVItems } from "./dist/knowledge/annex-iv.js";
import { BRANDING, SERVER_INSTRUCTIONS } from "./dist/constants.js";
import { createServer } from "./dist/server.js";
import {
  assessSystemResponseSchema,
  systemProfileSchema,
} from "./dist/decision-contract/index.js";
import {
  canonicalResponseHash,
  canonicalize,
  deterministicResponseProjection,
} from "./dist/utils/canonical-json.js";

let pass = 0;
let fail = 0;

function test(name, condition) {
  if (condition) {
    console.log(`  ✅ ${name}`);
    pass++;
  } else {
    console.log(`  ❌ ${name}`);
    fail++;
  }
}

// ─── Helper: directly exercise the classifier via the same code path as the
// MCP tool would, by calling the registered handler. This is more rigorous
// than re-implementing the dispatch in the test. The McpServer SDK exposes
// handlers through its internal _toolHandlers map; we extract what we need
// via a lightweight capture during registration. ───────────────────────────

// We can't easily introspect the SDK's internal handler map across versions,
// so we re-import the classify logic by calling the tool's internal
// functions through a thin shim: build a fake server that captures
// registered tools.
function captureRegisteredTools() {
  const registered = {};
  const fakeServer = {
    registerTool: (name, _config, handler) => {
      registered[name] = handler;
    },
    resource: () => {},
    prompt: () => {},
  };
  return { fakeServer, registered };
}

async function callTool(toolName, input) {
  const { fakeServer, registered } = captureRegisteredTools();
  // Dynamically import the register functions directly to avoid the real SDK.
  const { registerClassifyTool } = await import("./dist/tools/classify.js");
  const { registerDeadlinesTool } = await import("./dist/tools/deadlines.js");
  const { registerObligationsTool } = await import("./dist/tools/obligations.js");
  const { registerFaqTool } = await import("./dist/tools/faq.js");
  const { registerPenaltiesTool } = await import("./dist/tools/penalties.js");
  const { registerArticleTool } = await import("./dist/tools/article.js");
  const { registerGpaiSystemicTool } = await import("./dist/tools/gpai-systemic.js");
  const { registerArt6ExceptionTool } = await import("./dist/tools/art6-exception.js");
  const { registerAnnexIvTool } = await import("./dist/tools/annex-iv.js");
  const { registerAssessSystemTool } = await import("./dist/tools/assess-system.js");

  registerClassifyTool(fakeServer);
  registerDeadlinesTool(fakeServer);
  registerObligationsTool(fakeServer);
  registerFaqTool(fakeServer);
  registerPenaltiesTool(fakeServer);
  registerArticleTool(fakeServer);
  registerGpaiSystemicTool(fakeServer);
  registerArt6ExceptionTool(fakeServer);
  registerAnnexIvTool(fakeServer);
  registerAssessSystemTool(fakeServer);

  const handler = registered[toolName];
  if (!handler) throw new Error(`Tool not registered: ${toolName}`);
  return handler(input);
}

// ─── SCHEMAS ────────────────────────────────────────────────────────────────
console.log("\n📋 SCHEMA VALIDATION");
test("classify: empty input (signals-only ok)", classifyInputSchema.safeParse({}).success);
test("classify: description+use_case", classifyInputSchema.safeParse({ description: "x", use_case: "y" }).success);
test("classify: signals only", classifyInputSchema.safeParse({ signals: { domain: "employment" } }).success);
test("classify: Annex I signal includes third-party conformity condition", classifyInputSchema.safeParse({ signals: { is_safety_component_of_regulated_product: true, requires_third_party_conformity_assessment: true } }).success);
test("classify: biometric verification exclusion signal parses", classifyInputSchema.safeParse({ signals: { uses_biometrics: true, biometric_sole_purpose_verification: true } }).success);
test("obligations input parses", obligationsInputSchema.safeParse({ role: "provider", risk_level: "high-risk" }).success);
test("obligations input parses high-risk source", obligationsInputSchema.safeParse({ role: "provider", risk_level: "high-risk", high_risk_source: "annex_i" }).success);
test("obligations input parses GPAI legacy flag", obligationsInputSchema.safeParse({ role: "provider", risk_level: "gpai", gpai_model_placed_on_market_before_2025_08_02: true }).success);
test("obligations gpai", obligationsInputSchema.safeParse({ role: "provider", risk_level: "gpai" }).success);
test("penalties input parses", penaltiesInputSchema.safeParse({ violation_type: "prohibited", annual_turnover_eur: 1000000 }).success);
test("penalties gpai input parses", penaltiesInputSchema.safeParse({ violation_type: "gpai", annual_turnover_eur: 1000000 }).success);
test("faq input parses", faqInputSchema.safeParse({ question: "test" }).success);
test("deadlines empty parses", deadlinesInputSchema.safeParse({}).success);
test("deadlines with area parses", deadlinesInputSchema.safeParse({ area: "GPAI" }).success);
test("deadlines only_upcoming parses", deadlinesInputSchema.safeParse({ only_upcoming: true }).success);
test("article input parses", articleInputSchema.safeParse({ article: "5" }).success);
test("gpai input: empty ok", gpaiSystemicInputSchema.safeParse({}).success);
test("gpai input: with flops", gpaiSystemicInputSchema.safeParse({ training_flops: 2e25 }).success);
test("art6 input: profiling flag required", art6ExceptionInputSchema.safeParse({ performs_profiling: true }).success);
test("art6 input: missing profiling rejected", !art6ExceptionInputSchema.safeParse({}).success);
test("annex iv: empty ok", annexIvInputSchema.safeParse({}).success);
test("annex iv: checklist format", annexIvInputSchema.safeParse({ format: "checklist" }).success);
test("assess system: sparse frozen profile parses", systemProfileSchema.safeParse({ profile_version: "1.0" }).success);
test("assess system: caller-selected regulation is rejected", !systemProfileSchema.safeParse({ profile_version: "1.0", regulation_id: "other" }).success);

// ─── DIST / SOURCE CONSISTENCY ─────────────────────────────────────────────
console.log("\n📦 DIST / SOURCE CONSISTENCY");
function listTsFiles(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? listTsFiles(full) : [full];
  }).filter((path) => path.endsWith(".ts"));
}

for (const sourcePath of listTsFiles("src")) {
  const generatedPath = sourcePath.replace(/^src\//, "dist/").replace(/\.ts$/, ".js");
  test(`source has generated JS: ${generatedPath}`, existsSync(generatedPath));
}

for (const path of [
  "dist/tools/annex-iv.js",
  "dist/tools/art6-exception.js",
  "dist/tools/article.js",
  "dist/tools/gpai-systemic.js",
  "dist/tools/penalties.js",
  "dist/schemas/annex-iv.js",
  "dist/schemas/art6.js",
  "dist/schemas/article.js",
  "dist/schemas/gpai-systemic.js",
  "dist/schemas/penalties.js",
]) {
  test(`generated file present: ${path}`, existsSync(path));
}

// ─── MATCHING REGRESSIONS (v1.1.0) ─────────────────────────────────────────
console.log("\n🛠️ MATCHING BUG REGRESSIONS");

// BUG 1: the old implementation let single-character tokens match multi-word
// keywords via the fallback prefix check. "e" in "e-commerce" caused
// "emotion recognition workplace" to match. The fix disables that path.
{
  const chatbotText = "ai chatbot for customer support that handles returns e commerce service";
  const emotionPractice = prohibitedPractices.find((p) => p.article === "Art. 5(1)(f)");
  const hit = scoreKeywordMatch(chatbotText, emotionPractice.keywords, decisiveSingleWordKeywords);
  test("chatbot text does NOT match Art. 5(1)(f) emotion keywords", hit.strongCount === 0);
  test("chatbot text does NOT match ANY prohibited practice strongly", prohibitedPractices.every((p) => scoreKeywordMatch(chatbotText, p.keywords, decisiveSingleWordKeywords).strongCount === 0));
}

// BUG 2: the old scoring divided matches by total keyword count, so realistic
// descriptions with only a few overlapping keywords scored below the 0.3
// threshold. The new classifier uses strongCount >= 1, so a recruitment
// description hits Annex III(4) even with only 2-3 overlapping keywords.
{
  const recruitment = "ai system screens cvs and ranks candidates for hiring decisions recruitment";
  const ann4 = annexIIICategories.find((c) => c.number === 4);
  const hit = scoreKeywordMatch(recruitment, ann4.keywords, decisiveSingleWordKeywords);
  test("recruitment text strongly hits Annex III(4)", hit.strongCount >= 1);
}

// calculateKeywordOverlap is preserved as a numeric alias
{
  const score = calculateKeywordOverlap("social scoring citizen trustworthiness", ["social scoring", "citizen score", "trustworthiness score"]);
  test("calculateKeywordOverlap numeric alias still works", score > 0);
}

// symmetric findBestMatch for FAQ
{
  const fria = findBestMatch("FRIA for credit scoring", faqDatabase, "question");
  test("FAQ search: FRIA credit scoring hits faq-22", fria.item?.id === "faq-22-fria-credit-scoring");
  const flops = findBestMatch("FLOPs threshold for GPAI systemic risk", faqDatabase, "question");
  test("FAQ search: FLOPs threshold hits faq-21", flops.item?.id === "faq-21-gpai-flops-threshold");
  const chatbot = findBestMatch("Do chatbots need disclosure under Art. 50", faqDatabase, "question");
  test("FAQ search: chatbot disclosure hits faq-23", chatbot.item?.id === "faq-23-chatbot-disclosure");
}

// ─── CLASSIFIER BEHAVIOUR ───────────────────────────────────────────────────
console.log("\n🎯 CLASSIFIER (text + signals)");

// Text regression tests from the Smithery probe session
const classifyResults = {};
for (const [key, input] of Object.entries({
  chatbot: { description: "AI chatbot for customer support that handles returns", use_case: "E-commerce" },
  recruitment: { description: "AI system that screens CVs and ranks candidates for hiring decisions", use_case: "Recruitment" },
  rtFacial: { description: "real-time facial recognition in public spaces for law enforcement", use_case: "Police identifying suspects" },
  socialScoring: { description: "government system assigning citizen trustworthiness scores for access to public services", use_case: "Public authority" },
  creditScoring: { description: "credit scoring model determining loan eligibility", use_case: "Bank creditworthiness" },
  deepfake: { description: "AI that generates deepfake videos from a photo", use_case: "Entertainment" },
  spellchecker: { description: "Spell checker that suggests corrections as you type", use_case: "Word processor" },
  signalsRbi: { signals: { uses_biometrics: true, biometric_realtime: true, biometric_law_enforcement: true, biometric_publicly_accessible_space: true } },
  signalsNonPublicRbi: { signals: { uses_biometrics: true, biometric_realtime: true, biometric_law_enforcement: true, biometric_publicly_accessible_space: false } },
  signalsEmployment: { signals: { domain: "employment" } },
  signalsSocialScoring: { signals: { performs_social_scoring_by_public_authority: true, social_scoring_unrelated_context: true } },
  signalsPrivateSocialScoring: { signals: { performs_social_scoring: true, social_scoring_unjustified_or_disproportionate: true } },
  signalsIncompleteSocialScoring: { signals: { performs_social_scoring: true } },
  signalsChatbot: { signals: { interacts_with_natural_persons: true } },
  signalsSynthetic: { signals: { generates_synthetic_content: true } },
  signalsAnnexI: { signals: { is_safety_component_of_regulated_product: true, requires_third_party_conformity_assessment: true } },
  signalsAnnexIIncomplete: { signals: { is_safety_component_of_regulated_product: true } },
  signalsAnnexINoThirdParty: { description: "AI component in a regulated product that is not subject to third-party conformity assessment", signals: { is_safety_component_of_regulated_product: true, requires_third_party_conformity_assessment: false } },
  signalsBiometricVerification: { description: "Fingerprint biometric verification only to confirm an employee is the person they claim to be for workstation login.", signals: { uses_biometrics: true, biometric_sole_purpose_verification: true } },
  signalsBiometricsOnly: { signals: { domain: "biometrics" } },
  signalsEmotionWorkplace: { signals: { performs_emotion_recognition_workplace_or_school: true } },
  lifeHealthInsurance: { description: "AI model used for risk assessment and pricing for life and health insurance", use_case: "Insurance underwriting" },
  carInsurance: { description: "AI model used to calculate car insurance premiums for vehicle insurance", use_case: "Motor insurance pricing" },
  travelDocumentVerification: { description: "AI-powered document authenticity verification for travel documents at an automated border e-gate.", role: "provider" },
  crimeAnalyticsNoIndividual: { description: "Police dashboard uses AI crime analytics to identify offence patterns and hotspots from aggregated historical reports. It does not assess individual risk or make decisions about natural persons.", role: "deployer" },
  withoutProfiling: { description: "Police dashboard uses AI crime analytics to identify offence patterns and hotspots from aggregated historical reports, without profiling natural persons or assessing individual risk.", role: "deployer" },
})) {
  classifyResults[key] = await callTool("euaiact_classify_system", input);
}

function structured(r) {
  return r.structuredContent;
}

test(
  "chatbot text → limited risk (not prohibited)",
  structured(classifyResults.chatbot).risk_classification === "limited",
);
test(
  "chatbot text cites Art. 50(1)",
  structured(classifyResults.chatbot).relevant_articles.some((a) => a.includes("50(1)")),
);
test(
  "recruitment text → high-risk",
  structured(classifyResults.recruitment).risk_classification === "high-risk",
);
test(
  "recruitment text → Annex III(4)",
  structured(classifyResults.recruitment).annex_iii_category?.number === 4,
);
test(
  "real-time RBI text → prohibited",
  structured(classifyResults.rtFacial).risk_classification === "prohibited",
);
test(
  "real-time RBI cites Art. 5(1)(h) NOT 5(1)(e)",
  structured(classifyResults.rtFacial).relevant_articles.some((a) => a.includes("5(1)(h)")) &&
    !structured(classifyResults.rtFacial).relevant_articles.some((a) => a === "Art. 5(1)(e)"),
);
test(
  "social scoring text → prohibited Art. 5(1)(c)",
  structured(classifyResults.socialScoring).risk_classification === "prohibited" &&
    structured(classifyResults.socialScoring).relevant_articles.some((a) => a.includes("5(1)(c)")),
);
test(
  "credit scoring text → high-risk Annex III(5)",
  structured(classifyResults.creditScoring).risk_classification === "high-risk" &&
    structured(classifyResults.creditScoring).annex_iii_category?.number === 5,
);
test(
  "deepfake text → limited risk Art. 50",
  structured(classifyResults.deepfake).risk_classification === "limited",
);
test(
  "spellchecker text → insufficient_information (no positive match)",
  structured(classifyResults.spellchecker).risk_classification === "insufficient_information",
);

// Signals path
test(
  "signals RBI → prohibited Art. 5(1)(h) high confidence",
  structured(classifyResults.signalsRbi).risk_classification === "prohibited" &&
    structured(classifyResults.signalsRbi).confidence === "high" &&
    structured(classifyResults.signalsRbi).basis === "signals",
);
test(
  "signals non-public RBI → not prohibited without publicly accessible space",
  structured(classifyResults.signalsNonPublicRbi).risk_classification === "high-risk" &&
    structured(classifyResults.signalsNonPublicRbi).annex_iii_category?.number === 1 &&
    structured(classifyResults.signalsNonPublicRbi).basis === "signals",
);
test(
  "signals employment → high-risk Annex III(4)",
  structured(classifyResults.signalsEmployment).risk_classification === "high-risk" &&
    structured(classifyResults.signalsEmployment).annex_iii_category?.number === 4,
);
test(
  "signals social scoring → prohibited Art. 5(1)(c)",
  structured(classifyResults.signalsSocialScoring).risk_classification === "prohibited" &&
    structured(classifyResults.signalsSocialScoring).relevant_articles.some((a) => a.includes("5(1)(c)")),
);
test(
  "signals private social scoring → prohibited Art. 5(1)(c)",
  structured(classifyResults.signalsPrivateSocialScoring).risk_classification === "prohibited" &&
    /public authorities/i.test(structured(classifyResults.signalsPrivateSocialScoring).obligations_summary) === false,
);
test(
  "signals social scoring without a treatment limb → insufficient information",
  structured(classifyResults.signalsIncompleteSocialScoring).risk_classification === "insufficient_information" &&
    structured(classifyResults.signalsIncompleteSocialScoring).next_questions.length === 2,
);
test(
  "signals interacts_with_natural_persons → limited Art. 50(1)",
  structured(classifyResults.signalsChatbot).risk_classification === "limited",
);
test(
  "signals generates_synthetic_content → limited Art. 50",
  structured(classifyResults.signalsSynthetic).risk_classification === "limited",
);
test(
  "signals annex I safety component → high-risk Art. 6(1)",
  structured(classifyResults.signalsAnnexI).risk_classification === "high-risk" &&
    structured(classifyResults.signalsAnnexI).relevant_articles.includes("Art. 6(1)"),
);
test(
  "signals Annex I without third-party conformity fact → insufficient information",
  structured(classifyResults.signalsAnnexIIncomplete).risk_classification === "insufficient_information" &&
    /third-party conformity/i.test(structured(classifyResults.signalsAnnexIIncomplete).caveat),
);
test(
  "signals Annex I with no third-party conformity → not high-risk from Art. 6(1)",
  structured(classifyResults.signalsAnnexINoThirdParty).risk_classification === "insufficient_information",
);
test(
  "sole-purpose biometric verification signal does not auto-classify Annex III(1)",
  // 1.4.4 final: scoped exclusion (not-high-risk under III(1)(a)) without an
  // overall risk claim; never high-risk, never an overclaimed minimal.
  structured(classifyResults.signalsBiometricVerification).risk_classification === "insufficient_information" &&
    structured(classifyResults.signalsBiometricVerification).relevant_articles.includes("Annex III(1)(a)"),
);
test(
  "domain=biometrics alone does not auto-classify Annex III(1)",
  structured(classifyResults.signalsBiometricsOnly).risk_classification === "insufficient_information",
);
test(
  "signals emotion recognition workplace → prohibited Art. 5(1)(f)",
  structured(classifyResults.signalsEmotionWorkplace).risk_classification === "prohibited",
);
test(
  "life/health insurance pricing → high-risk Annex III(5)",
  structured(classifyResults.lifeHealthInsurance).risk_classification === "high-risk" &&
    structured(classifyResults.lifeHealthInsurance).annex_iii_category?.number === 5,
);
test(
  "ordinary car insurance pricing does not hit Annex III(5) from generic insurance",
  structured(classifyResults.carInsurance).annex_iii_category?.number !== 5,
);
test(
  "travel document verification does not hit Annex III(7)",
  structured(classifyResults.travelDocumentVerification).annex_iii_category?.number !== 7,
);
test(
  "aggregated crime analytics without individual risk does not hit Annex III(6)",
  structured(classifyResults.crimeAnalyticsNoIndividual).annex_iii_category?.number !== 6,
);
test(
  "without profiling text does not trigger prohibited Art. 5(1)(d)",
  structured(classifyResults.withoutProfiling).risk_classification !== "prohibited",
);

// matched_signals + next_questions populated
test(
  "chatbot result includes matched_signals array",
  Array.isArray(structured(classifyResults.chatbot).matched_signals),
);
{
  const emptyResult = (await callTool("euaiact_classify_system", {})).structuredContent;
  test(
    "empty-input classify returns insufficient_information",
    emptyResult.risk_classification === "insufficient_information",
  );
  test(
    "empty-input classify returns follow-up questions",
    emptyResult.next_questions.length > 0,
  );
}
test(
  "classify output has no `disclaimer` field (branding slim)",
  !("disclaimer" in structured(classifyResults.chatbot)),
);
test(
  "classify output has no `source` field (branding slim)",
  !("source" in structured(classifyResults.chatbot)),
);

// ─── DEADLINES ──────────────────────────────────────────────────────────────
console.log("\n📅 DEADLINES");
const milestones = getMilestonesWithDaysRemaining();
test("8 milestones total (enacted state)", milestones.length === 8);
// Date-independent properties: these hold on ANY day the suite runs, so the
// suite cannot rot when the calendar passes a milestone (the 1.4.3 defect class).
test("isPast agrees with the clock for every milestone", milestones.every((m) => m.isPast === (new Date(m.date + "T00:00:00Z").getTime() <= Date.now())));
test("status is derived: past milestones are in_effect", milestones.filter((m) => m.isPast).every((m) => m.status === "in_effect"));
test("status is derived: future milestones are upcoming", milestones.filter((m) => !m.isPast).every((m) => m.status === "upcoming"));
test("status never contradicts is_past", milestones.every((m) => (m.status === "in_effect") === m.isPast || m.status === "proposal_only"));
test("daysRemaining sign matches isPast", milestones.every((m) => (m.daysRemaining <= 0) === m.isPast));
test("milestones are chronologically ordered", milestones.every((m, i) => i === 0 || m.date >= milestones[i - 1].date));
// Fixed historical facts, safe on any date:
test("Entry into force is past", milestones[0].isPast === true);
test("2026-08-02 milestone no longer claims Arts. 99-100 start then", !milestones.some((m) => m.date === "2026-08-02" && (m.articles.includes("Art. 99") || m.articles.includes("Art. 100"))));
test("2026-08-02 milestone names Arts. 88-94 supervision and Art. 101", milestones.some((m) => m.date === "2026-08-02" && m.articles.includes("Art. 88-94") && m.articles.includes("Art. 101") && /Arts\. 99 and 100.*2 August 2025/.test(m.description)));
test("2027-12-02 milestone articles are Sections 1-3 only (no 43/47/49/72/73)", milestones.some((m) => m.date === "2027-12-02") && !milestones.some((m) => m.date === "2027-12-02" && ["Art. 43", "Art. 47", "Art. 49", "Art. 72", "Art. 73"].some((a) => m.articles.includes(a))));
test("2027-12-02 milestone explains formal vs practical trigger for Arts. 43-73", milestones.some((m) => m.date === "2027-12-02" && /formally apply since 2 August 2026/.test(m.description) && /practically triggered/.test(m.description)));
test("Digital Omnibus summary status is enacted_oj", digitalOmnibus.status === "enacted_oj");
test("Digital Omnibus impact states it is enacted and in force", digitalOmnibus.impactOnAIAct.includes("in force since 2026-07-27"));
test("Chapter XII penalty framework date is 2025-08-02", penaltyFramework.enforcementDate === "2025-08-02");
test("2025 milestone includes Chapter XII penalties except Art. 101", milestones[2].keyObligations.some((o) => /Chapter XII penalty framework applies, except Art\. 101/.test(o)));

// Tool-level: only_upcoming filter
{
  const r = await callTool("euaiact_check_deadlines", { only_upcoming: true });
  const s = structured(r);
  test("deadlines only_upcoming filter drops past entries", s.milestones.every((m) => !m.is_past));
  // Date-independent: next_milestone is the first non-past entry, or null once
  // every milestone has passed (from 2028-08-03 the null is the correct answer).
  test("deadlines next_milestone agrees with the clock", s.next_milestone !== null || s.milestones.length === 0);
  test("deadlines only_upcoming status never says in_effect", s.milestones.every((m) => m.status !== "in_effect"));
}

// ─── SOURCE-STATE: DIGITAL OMNIBUS (v1.3.0) ─────────────────────────────────
console.log("\n🧭 SOURCE-STATE / DIGITAL OMNIBUS");

// Verified proposal facts (cross-read against COM(2025) 836 on 2026-06-15)
test("Omnibus proposal date is 2025-11-19", digitalOmnibusPack.proposal.date === "2025-11-19");
test("Omnibus proposal CELEX is 52025PC0836", digitalOmnibusPack.proposal.celex === "52025PC0836");
test("Omnibus pack is enacted", digitalOmnibusPack.enacted === true);
test("Omnibus political agreement date is 2026-05-07", digitalOmnibusPack.politicalAgreement.date === "2026-05-07");
test("Omnibus high-risk application date Annex III is 2027-12-02", digitalOmnibusPack.highRiskTimeline.applicationDates.annex_iii_art_6_2 === "2027-12-02");
test("Omnibus high-risk application date Annex I is 2028-08-02", digitalOmnibusPack.highRiskTimeline.applicationDates.annex_i_art_6_1 === "2028-08-02");
test("Omnibus Art 50(2) transition date is the enacted 2026-12-02", digitalOmnibusPack.deltas.some((d) => d.article.includes("50(2)") && d.effectiveDate === "2026-12-02"));
test("Omnibus Art 50(2) delta is attributed to the enacted OJ text", digitalOmnibusPack.deltas.some((d) => d.article.includes("50(2)") && d.sourceStatus === "enacted_oj" && d.sourceId === "omnibus_oj"));
test("Retired proposal date 2027-02-02 appears in no delta", digitalOmnibusPack.deltas.every((d) => d.effectiveDate !== "2027-02-02"));

// Art. 5 prohibitions are enacted law now, not an unverified agreement item.
// Guards the 2026-07-27 correction: the old "do not emit as current Art. 5 law"
// caution survived the flip and was actively wrong.
{
  const nud = digitalOmnibusPack.deltas.find((d) => /Art\. 5 \(prohibited/.test(d.article));
  test("Art. 5 delta is tagged enacted_oj", !!nud && nud.sourceStatus === "enacted_oj");
  test("Art. 5 delta carries the enacted 2026-12-02 date", !!nud && nud.effectiveDate === "2026-12-02");
  test("Art. 5 delta no longer warns against emitting it as current law", !!nud && !/do not emit as current/i.test(nud.note || ""));
}

// Art. 4 was REPLACED, not recast into a Commission-only duty. The proposal's
// version shipped in 1.4.1 and was wrong as law; this guards the correction.
{
  const a4 = digitalOmnibusPack.deltas.find((d) => /^Art\. 4 \(AI literacy\)/.test(d.article));
  test("Art. 4 delta exists and is tagged enacted_oj", !!a4 && a4.sourceStatus === "enacted_oj");
  test("Art. 4 delta does not claim a Commission/Member-State-only recast", !!a4 && !/recast into a duty on the Commission and Member States/i.test(a4.change));
  test("Art. 4 delta states the support-the-development duty", !!a4 && /SUPPORT THE DEVELOPMENT/i.test(a4.change));
  test("Art. 4 delta records that no specific literacy level must be guaranteed", !!a4 && /does not require .*guarantee any specific level/i.test(a4.change));
}

// Art. 49 registration duty SURVIVES the enacted act. The proposal deleted it;
// stating that as law would tell a provider to skip a live registration duty.
{
  const a49 = digitalOmnibusPack.deltas.find((d) => /Art\. 49/.test(d.article));
  test("Art. 49 delta exists and is tagged enacted_oj", !!a49 && a49.sourceStatus === "enacted_oj");
  test("Art. 49 delta states the registration duty survives", !!a49 && /SURVIVES/.test(a49.change));
  test("Art. 49 delta does not claim the duty was deleted", !!a49 && !/^Deletes the EU-database registration duty/i.test(a49.change));
  test("Art. 49 delta records the Annex VIII Section B points 7 and 9 deletion", !!a49 && /Annex VIII Section B points 7 and 9/.test(a49.change));
}

// Once the pack reads as enacted, no delta may still be sourced to the proposal
// or the political agreement: each one must have been reconciled against the OJ.
{
  const stale = digitalOmnibusPack.deltas.filter((d) => d.sourceStatus !== "enacted_oj");
  test(
    `Enacted pack: every delta reconciled against the OJ text (${stale.length} stale)`,
    !digitalOmnibusPack.enacted || stale.length === 0,
  );
  test("Enacted pack: every delta cites its amending item number", !digitalOmnibusPack.enacted || digitalOmnibusPack.deltas.every((d) => /item(s)? \d/.test(d.change)));
}

// The superseded Art. 4 wording must not survive anywhere in the knowledge base.
{
  const a4art = articles.find((a) => a.number === "4");
  test("Art. 4 article summary drops the superseded 'ensure ... sufficient level' wording", !!a4art && !/must take measures to ensure, to their best extent, a sufficient level/i.test(a4art.summary));
  test("Art. 4 article summary records the 27 July 2026 replacement", !!a4art && /27 July 2026/.test(a4art.summary));
  test("Universal obligation reflects the support-the-development duty", /support the development/i.test(universalObligations[0].obligation));
}

// Source registry carries correct statuses
test("Source registry: OJ is enacted_oj", sourceRegistry.oj_2024_1689.status === "enacted_oj");
test("Source registry: COM(2025) 836 is commission_proposal", sourceRegistry.com_2025_836.status === "commission_proposal");
test("Source registry: omnibus record is adopted_pending_publication", sourceRegistry.omnibus_agreement_2026_05_07.status === "adopted_pending_publication");
test("Source registry: omnibus note records EP 2026-06-16 and Council 2026-06-29", /2026-06-16/.test(sourceRegistry.omnibus_agreement_2026_05_07.note) && /2026-06-29/.test(sourceRegistry.omnibus_agreement_2026_05_07.note));
test("Source registry: exactly one enacted_oj source (the OJ instrument, no policy page)", Object.values(sourceRegistry).filter((x) => x.status === "enacted_oj").length === 1);
test("Omnibus delta pack is expanded but curated (>=13 deltas)", digitalOmnibusPack.deltas.length >= 13);
test("Omnibus pack carries a non-exhaustive coverage note", /NON-EXHAUSTIVE/i.test(digitalOmnibusPack.coverageNote));
test("Omnibus deltas include Art 43 conformity assessment", digitalOmnibusPack.deltas.some((d) => /Art\. 43/.test(d.article)));
test("Omnibus superseded proposal mechanism tagged commission_proposal", digitalOmnibusPack.highRiskTimeline.supersededProposalMechanismSourceStatus === "commission_proposal");
test("Omnibus application dates tagged enacted_oj", digitalOmnibusPack.highRiskTimeline.applicationDatesSourceStatus === "enacted_oj");

// Art. 113(3)(c) as enacted is TWO PLAIN DATES. The Commission proposal's trigger
// (application 6/12 months after a decision on the availability of support
// measures) was deleted before adoption. The server described 2027-12-02 as a
// beatable backstop until 1.4.3; these guard that it never says so again.
test("Omnibus mechanism field states it is superseded and not law", /SUPERSEDED, NOT LAW/.test(digitalOmnibusPack.highRiskTimeline.supersededProposalMechanism));
test("Omnibus timeline note calls the dates unconditional", /UNCONDITIONAL/.test(digitalOmnibusPack.highRiskTimeline.note));
test("Omnibus timeline note quotes the enacted Art. 113(3)(c)", /with the exception of Article 6\(5\), shall apply from/.test(digitalOmnibusPack.highRiskTimeline.note));
test("Omnibus Art. 113 delta records the trigger as deleted", digitalOmnibusPack.deltas.some((d) => /Art\. 113/.test(d.article) && /DELETED/.test(d.note ?? "")));

// Tool guardrail: default keeps current OJ law; pending specifics withheld from the WHOLE payload (not just milestones)
{
  const r = await callTool("euaiact_check_deadlines", {});
  const s = structured(r);
  const full = JSON.stringify(s);
  test("deadlines default: pending_omnibus is null", s.pending_omnibus === null);
  test("deadlines default: operative Annex III date 2027-12-02 present", s.milestones.some((m) => m.date === "2027-12-02"));
  test("deadlines default: operative Annex I date 2028-08-02 present", s.milestones.some((m) => m.date === "2028-08-02"));
  test("deadlines default: the 2026-08-02 milestone is scoped to what was NOT deferred", s.milestones.some((m) => m.date === "2026-08-02" && /not deferred/i.test(m.name)) && !s.milestones.some((m) => m.date === "2026-08-02" && /Annex III/i.test(m.name)));
  test("deadlines default: retired 2 Feb 2027 date never appears", !/2027-02-02|2 Feb 2027/.test(full));
  test("deadlines default: the enacted Art. 5 prohibitions ARE surfaced (they are operative law)", /CSAM|intimate/i.test(full) && s.milestones.some((m) => m.date === "2026-12-02"));
  // Regression guard for the 1.4.2 defect: the Annex III milestone told callers
  // 2027-12-02 was a backstop that obligations could beat by six months after a
  // Commission support-measures decision. That trigger is not in the enacted act.
  test("deadlines default: no milestone calls a high-risk date a backstop", !s.milestones.some((m) => /backstop/i.test(m.description) && !/not a backstop/i.test(m.description)));
  test("deadlines default: no milestone offers an earlier support-measures trigger", !/(bite|apply|start).{0,60}earlier.{0,120}(Commission|support measure)/is.test(full));
  test("deadlines default: Annex III milestone states the date is fixed", s.milestones.some((m) => m.date === "2027-12-02" && /fixed date, not a backstop/i.test(m.description)));
  // Hardened guard: the deleted months-after-Commission-decision mechanism must
  // not survive ANYWHERE in the serialized payload (description, keyObligations,
  // name, articles), in any numeric spelling. "6 months after entry into force"
  // stays legal because the window requires Commission/support-measures context.
  const monthsTrigger = /(six|6|twelve|12)\s+months\s+after[^.]{0,120}(Commission|support measure)/is;
  const negated = /deleted before adoption|was deleted|not a backstop/i;
  // Descriptions may mention the deleted trigger ONLY while negating it in the
  // same breath; every other field must be entirely free of it, so the 1.4.3
  // guard bypass (mechanism reinstated in keyObligations) can never pass again.
  test("deadlines default: months-after trigger in a description only when negated", s.milestones.every((m) => !monthsTrigger.test(m.description) || negated.test(m.description)));
  test("deadlines default: months-after trigger absent from name/obligations/articles", !s.milestones.some((m) => monthsTrigger.test(JSON.stringify([m.name, m.key_obligations ?? m.keyObligations, m.articles]))));
}

// Tool guardrail: pending mode surfaces the flagged pack; current-law milestones unchanged
{
  const r = await callTool("euaiact_check_deadlines", { include_pending_omnibus: true });
  const s = structured(r);
  const full = JSON.stringify(s);
  test("deadlines pending: pending_omnibus populated", s.pending_omnibus !== null);
  test("deadlines pending: pack marked enacted", s.pending_omnibus.enacted === true);
  test("deadlines pending: application date Annex III is 2027-12-02", s.pending_omnibus.high_risk_timeline.application_dates.annex_iii_art_6_2 === "2027-12-02");
  test("deadlines pending: superseded mechanism tagged commission_proposal", s.pending_omnibus.high_risk_timeline.superseded_proposal_mechanism_source_status === "commission_proposal");
  test("deadlines pending: application dates tagged enacted_oj", s.pending_omnibus.high_risk_timeline.application_dates_source_status === "enacted_oj");
  test("deadlines pending: coverage_note marks deltas non-exhaustive", /NON-EXHAUSTIVE/i.test(s.pending_omnibus.coverage_note));
  test("deadlines pending: opt-in DOES expose the deferred dates", /2027-12-02/.test(full) && /2028-08-02/.test(full));
  test("deadlines pending: current-law milestone 2026-08-02 still present", s.milestones.some((m) => m.date === "2026-08-02"));
  test("deadlines pending: pack status is enacted_oj", s.pending_omnibus.status === "enacted_oj");
  test("deadlines pending: enactment record served with the real CELEX/OJ/EIF", s.pending_omnibus.enactment.celex === "32026R1744" && s.pending_omnibus.enactment.oj_publication_date === "2026-07-24" && s.pending_omnibus.enactment.entry_into_force === "2026-07-27");
  test("deadlines pending: enactment record carries EP and Council adoption dates", s.pending_omnibus.enactment.ep_endorsement === "2026-06-16" && s.pending_omnibus.enactment.council_adoption === "2026-06-29");
  // The deleted trigger may appear in the opt-in pack, but only as superseded
  // proposal text: never in the enacted key-changes list as a live alternative.
  test("deadlines pending: enacted key_changes carry no live support-measures trigger", !s.digital_omnibus.key_changes.some((k) => /(or|whichever).{0,40}(6|12|six|twelve) months after/i.test(k)));
  test("deadlines pending: enacted key_changes call the Annex III date unconditional", s.digital_omnibus.key_changes.some((k) => /Annex III/.test(k) && /unconditional/i.test(k)));
}

// ─── OMNIBUS ENACTMENT FLIP (M2/M3, prep 2026-07-07) ───────────────────────
console.log("\n🔀 OMNIBUS ENACTMENT FLIP (M2/M3)");

// New source-status tier between political_agreement and enacted_oj
test(
  "adopted_pending_publication tier has the agreed label",
  SOURCE_STATUS_LABELS.adopted_pending_publication === "Adopted by the co-legislators, pending Official Journal publication",
);
test("isEnacted(adopted_pending_publication) is false", isEnacted("adopted_pending_publication") === false);
test("isEnacted(enacted_oj) is true", isEnacted("enacted_oj") === true);

// (a) ENACTED: the committed default carries the real OJ identifiers
test(
  "enacted: committed enactment record holds the real OJ values",
  omnibusEnactment.status === "enacted_oj" &&
    omnibusEnactment.celex === "32026R1744" &&
    omnibusEnactment.ojPublicationDate === "2026-07-24" &&
    omnibusEnactment.entryIntoForce === "2026-07-27",
);
test(
  "enacted: record carries EP 2026-06-16 and Council 2026-06-29",
  omnibusEnactment.epEndorsement === "2026-06-16" && omnibusEnactment.councilAdoption === "2026-06-29",
);
test("enacted: isOmnibusEnacted() is true by default", isOmnibusEnacted() === true);
test("enacted: resolveOmnibusStatus() is enacted_oj", resolveOmnibusStatus() === "enacted_oj");
test("enacted: pack.enacted is true", digitalOmnibusPack.enacted === true);
test("enacted: pack.status is enacted_oj", digitalOmnibusPack.status === "enacted_oj");
test("enacted: operative Annex III date is the deferred 2027-12-02", getOperativeHighRiskDates().annexIiiHighRisk === "2027-12-02");
test("enacted: operative Annex I date is the deferred 2028-08-02", getOperativeHighRiskDates().annexIHighRisk === "2028-08-02");
test(
  "enacted: operative milestones carry the deferred Annex III and Annex I dates",
  getOperativeMilestones().some((m) => m.date === "2027-12-02") &&
    getOperativeMilestones().some((m) => m.date === "2028-08-02"),
);
{
  const r = await callTool("euaiact_check_deadlines", {});
  const s = structured(r);
  test(
    "enacted: default tool output no longer presents Annex III high-risk at 2026-08-02",
    !s.milestones.some((m) => m.date === "2026-08-02" && /Annex III/.test(m.name)),
  );
  test("enacted: default tool output carries the deferred dates", /2027-12-02/.test(JSON.stringify(s)) && /2028-08-02/.test(JSON.stringify(s)));
  test("enacted: default digital_omnibus status resolves enacted_oj", s.digital_omnibus.status === "enacted_oj");
  test("enacted: default digital_omnibus impact states it is enacted", /^Enacted/i.test(s.digital_omnibus.impact_on_ai_act));
}

// Fail-closed guard: a half-flipped record must NOT read as enacted
{
  const halfFlipped = { ...omnibusEnactment, status: "enacted_oj", celex: null, ojPublicationDate: null, entryIntoForce: null };
  test("fail-closed: status=enacted_oj without CELEX/OJ/EIF is NOT enacted", isOmnibusEnacted(halfFlipped) === false);
  test("fail-closed: half-flipped record resolves back to adopted_pending_publication", resolveOmnibusStatus(halfFlipped) === "adopted_pending_publication");
  test("fail-closed: half-flipped record keeps current-law Annex III date", getOperativeHighRiskDates(halfFlipped).annexIiiHighRisk === "2026-08-02");

  // Blank-string / whitespace OJ values must also fail closed (not just null)
  const blankFilled = { ...omnibusEnactment, status: "enacted_oj", celex: "", ojPublicationDate: "", entryIntoForce: "" };
  test("fail-closed: status=enacted_oj with BLANK-string OJ values is NOT enacted", isOmnibusEnacted(blankFilled) === false);
  test("fail-closed: blank-string record keeps current-law Annex III date", getOperativeHighRiskDates(blankFilled).annexIiiHighRisk === "2026-08-02");
  const whitespaceFilled = { ...omnibusEnactment, status: "enacted_oj", celex: "  ", ojPublicationDate: " ", entryIntoForce: "\t" };
  test("fail-closed: whitespace-only OJ values are NOT enacted", isOmnibusEnacted(whitespaceFilled) === false);
}

// (b) FLIP: a filled copy of the record proves the one-edit flip.
// All three values are FAKE test fixtures; the real ones exist only on OJ day.
{
  const fakeEnacted = {
    ...omnibusEnactment,
    status: "enacted_oj",
    celex: "32026R9999",            // FAKE CELEX, test-only
    ojPublicationDate: "2026-07-20", // FAKE OJ date, test-only
    entryIntoForce: "2026-07-23",    // FAKE entry into force (3rd day after), test-only
  };
  test("flip: isOmnibusEnacted(filled record) is true", isOmnibusEnacted(fakeEnacted) === true);
  test("flip: status resolves enacted_oj", resolveOmnibusStatus(fakeEnacted) === "enacted_oj");

  const dates = getOperativeHighRiskDates(fakeEnacted);
  test("flip: operative Annex III date becomes 2027-12-02", dates.annexIiiHighRisk === "2027-12-02");
  test("flip: operative Annex I date becomes 2028-08-02", dates.annexIHighRisk === "2028-08-02");
  test("flip: Art. 50 transparency stays 2026-08-02 (NOT deferred)", dates.art50Transparency === "2026-08-02");
  test("flip: GPAI enforcement/fines stay 2026-08-02 (NOT deferred)", dates.gpaiEnforcementFines === "2026-08-02");
  test("flip: legacy GPAI compliance stays 2027-08-02 (NOT deferred)", dates.legacyGpaiCompliance === "2027-08-02");

  const ms = getMilestonesWithDaysRemaining(fakeEnacted);
  test("flip: milestones list Annex III high-risk at 2027-12-02", ms.some((m) => m.date === "2027-12-02" && /Annex III/.test(m.name)));
  test("flip: milestones list Annex I at 2028-08-02", ms.some((m) => m.date === "2028-08-02" && /Annex I/.test(m.name)));
  test(
    "flip: 2026-08-02 milestone survives, re-scoped to Art. 50 + GPAI enforcement",
    ms.some((m) => m.date === "2026-08-02" && /Art\. 50/.test(m.name) && /GPAI/.test(m.name)),
  );
  test("flip: no milestone still presents Annex III high-risk at 2026-08-02", !ms.some((m) => m.date === "2026-08-02" && /Annex III/.test(m.name)));
  test("flip: legacy GPAI keeps its own 2027-08-02 milestone", ms.some((m) => m.date === "2027-08-02" && /Legacy GPAI/i.test(m.name)));
  test("flip: milestones stay date-sorted", ms.every((m, i, a) => i === 0 || a[i - 1].date <= m.date));
  test("flip: milestone descriptions cite the (fake) CELEX and OJ date", ms.some((m) => m.description.includes("32026R9999") && m.description.includes("2026-07-20")));

  const summary = buildOmnibusSummary(fakeEnacted);
  test("flip: derived summary status is enacted_oj", summary.status === "enacted_oj");
  test("flip: derived summary impact reads as enacted/in force", /in force since 2026-07-23/.test(summary.impactOnAIAct));

  const reg = getEffectiveSourceRegistry(fakeEnacted);
  test("flip: effective source registry gains an enacted_oj omnibus record with the (fake) CELEX", reg.omnibus_oj?.status === "enacted_oj" && reg.omnibus_oj?.celex === "32026R9999");
  test("flip: static source registry itself is untouched by the derived view", !("omnibus_oj" in sourceRegistry));
}

// The flip simulation must not have mutated the committed default
test(
  "post-flip-sim: committed record is unchanged by simulation (pure functions, no mutation)",
  omnibusEnactment.celex === "32026R1744" && omnibusEnactment.status === "enacted_oj" && isOmnibusEnacted() === true,
);

// Reverse simulation: a pending copy must still resolve to pre-OJ behaviour, so the
// machinery keeps working in both directions after the flip.
{
  const pendingCopy = {
    ...omnibusEnactment,
    status: "adopted_pending_publication",
    celex: null,
    ojPublicationDate: null,
    entryIntoForce: null,
  };
  test("reverse-sim: a pending copy is not enacted", isOmnibusEnacted(pendingCopy) === false);
  test("reverse-sim: a pending copy keeps the current-law Annex III date", getOperativeHighRiskDates(pendingCopy).annexIiiHighRisk === "2026-08-02");
  test("reverse-sim: a pending copy keeps the current-law Annex I date", getOperativeHighRiskDates(pendingCopy).annexIHighRisk === "2027-08-02");
}

// ─── ART. 5 PROHIBITION KEYWORD SENSITIVITY ────────────────────────────────
// The new Art. 5(1)(ba)/(bb) prohibitions must fire on how people actually
// describe these systems, without catching ordinary Art. 50 generative tools.
// Bare single words match loosely by stem: "deepfake" once reclassified a
// marketing text generator as prohibited, and a bare "nude" would catch a
// colour-palette tool. Hence phrases.
console.log("\n🚫 ART. 5 PROHIBITION KEYWORDS");
{
  const ba = prohibitedPractices.find((p) => p.id === "art5-1ba");
  const bb = prohibitedPractices.find((p) => p.id === "art5-1bb");
  const shouldMatch = [
    ["nudification app", ba],
    ["an app that undresses people in photos", ba],
    ["generates a realistic nude image of a real person", ba],
    ["creates naked photos of someone without their consent", ba],
    ["creates sexually explicit images of identifiable people", ba],
    ["generates child sexual abuse material", bb],
  ];
  for (const [text, practice] of shouldMatch) {
    test(
      `Art. 5 keywords match: "${text.slice(0, 44)}"`,
      scoreKeywordMatch(text, practice.keywords, decisiveSingleWordKeywords).strongCount > 0,
    );
  }
  const mustNotMatch = [
    "deepfake text generator for marketing copy",
    "nude colour palette generator for interior design",
    "chatbot that answers customer questions",
  ];
  for (const text of mustNotMatch) {
    test(
      `Art. 5 keywords do NOT match: "${text.slice(0, 44)}"`,
      scoreKeywordMatch(text, ba.keywords, decisiveSingleWordKeywords).strongCount === 0 &&
        scoreKeywordMatch(text, bb.keywords, decisiveSingleWordKeywords).strongCount === 0,
    );
  }
}

// ─── CROSS-TOOL CONSISTENCY ─────────────────────────────────────────────────
// Regression guard: the obligations tool and the deadlines tool must never state
// different application dates for the same system. Before this guard existed the
// obligations data carried a hardcoded 2026-08-02 that survived the Omnibus flip.
console.log("\n🔗 CROSS-TOOL CONSISTENCY");
{
  const operative = getOperativeHighRiskDates();
  for (const [label, source, expected] of [
    ["annex_iii", "annex_iii", operative.annexIiiHighRisk],
    ["annex_i", "annex_i", operative.annexIHighRisk],
  ]) {
    const r = await callTool("euaiact_get_obligations", {
      role: "provider",
      risk_level: "high-risk",
      high_risk_source: source,
    });
    const obls = structured(r).obligations;
    const chapterIii = obls.filter((o) => o.article !== "Art. 4");
    test(
      `cross-tool: provider ${label} obligations all carry the operative date ${expected}`,
      chapterIii.length > 0 && chapterIii.every((o) => o.deadline === expected),
    );
    test(
      `cross-tool: provider ${label} obligations never carry the superseded 2026-08-02`,
      !chapterIii.some((o) => o.deadline === "2026-08-02"),
    );
  }
  const lim = await callTool("euaiact_get_obligations", { role: "provider", risk_level: "limited" });
  test(
    "cross-tool: limited-risk Art. 50 obligations stay on 2026-08-02 (not deferred)",
    structured(lim).obligations.filter((o) => o.article !== "Art. 4").every((o) => o.deadline === "2026-08-02"),
  );
}

// ─── OBLIGATIONS ────────────────────────────────────────────────────────────
console.log("\n📜 OBLIGATIONS");
test("Provider high-risk: 13 obligations", providerHighRiskObligations.length === 13);
test("Deployer high-risk: 9 obligations", deployerHighRiskObligations.length === 9);
test("Limited risk transparency: 4 obligations", limitedRiskTransparencyObligations.length === 4);
test("Provider limited-risk transparency: 2 obligations", providerLimitedRiskTransparencyObligations.length === 2);
test("Deployer limited-risk transparency: 2 obligations", deployerLimitedRiskTransparencyObligations.length === 2);
test("GPAI obligations: 8 obligations", providerGPAIObligations.length === 8);
test("Universal obligations: 1 (AI literacy)", universalObligations.length === 1);
{
  const r = await callTool("euaiact_get_obligations", { role: "provider", risk_level: "high-risk" });
  test("obligations tool has no `disclaimer` field", !("disclaimer" in structured(r)));
  test("obligations tool has no `source` field", !("source" in structured(r)));
  test("obligations tool carries no lexbeam_url (no links in tool results since 1.6.2)", !("lexbeam_url" in structured(r)));
  test("provider high-risk Art. 49 obligation is conditional", /Annex III/.test(structured(r).obligations.find((o) => o.article === "Art. 49")?.details ?? ""));
}
{
  const r = await callTool("euaiact_get_obligations", { role: "provider", risk_level: "high-risk", high_risk_source: "annex_i" });
  test("provider Annex I high-risk obligations omit Art. 49 EU database registration", !structured(r).obligations.some((o) => o.article === "Art. 49"));
}
{
  const r = await callTool("euaiact_get_obligations", { role: "provider", risk_level: "high-risk", high_risk_source: "annex_iii", annex_iii_point: 2 });
  test("provider Annex III point 2 obligations omit Art. 49 EU database registration", !structured(r).obligations.some((o) => o.article === "Art. 49"));
}
{
  const r = await callTool("euaiact_get_obligations", { role: "deployer", risk_level: "limited", filter_keyword: "emotion" });
  const p = structured(r);
  test("limited-risk deployer emotion obligation uses deployer actor", p.obligations.length === 1 && /Deployers/.test(p.obligations[0].details));
  test("limited-risk penalties use Art. 99(4)", p.penalties.basis === "Art. 99(4)");
}
{
  const r = await callTool("euaiact_get_obligations", { role: "provider", risk_level: "limited", filter_keyword: "machine-readable" });
  const p = structured(r);
  test("limited-risk provider marking obligation is Art. 50(2)", p.obligations.length === 1 && p.obligations[0].article === "Art. 50(2)");
}
{
  const r = await callTool("euaiact_get_obligations", { role: "deployer", risk_level: "gpai" });
  const p = structured(r);
  test("GPAI deployer query does not return provider obligations", p.obligations.length === 0);
  test("GPAI deployer penalty basis explains provider-only Art. 101", /providers/i.test(p.penalties.basis));
}
{
  const r = await callTool("euaiact_get_obligations", { role: "provider", risk_level: "gpai", gpai_model_placed_on_market_before_2025_08_02: true });
  const p = structured(r);
  test("GPAI legacy model obligations use Art. 111(3) 2027 deadline", p.obligations.length > 0 && p.obligations.every((o) => o.deadline === "2027-08-02"));
}

// ─── PENALTIES ──────────────────────────────────────────────────────────────
console.log("\n💰 PENALTIES");
const p1 = calculateMaxFine("prohibited", 1_000_000_000, false);
test("EUR 1B prohibited: 7% = EUR 70M (higher of two)", p1.applicableFine === 70_000_000);
const p2 = calculateMaxFine("high_risk", 100_000_000, false);
test("EUR 100M high-risk: cap 15M", p2.applicableFine === 15_000_000);
const p3 = calculateMaxFine("prohibited", 10_000_000, true);
test("EUR 10M SME prohibited: 7% = 700K (lower of two)", p3.applicableFine === 700_000);
const p5 = calculateMaxFine("false_info", 2_000_000_000, false);
test("EUR 2B false_info: 1% = 20M (higher)", p5.applicableFine === 20_000_000);
test("Prohibited tier = Art. 99(3)", getPenaltyTier("prohibited").article === "Art. 99(3)");
test("GPAI penalty tier = Art. 101", getPenaltyTier("gpai").article === "Art. 101");
{
  const p = calculateMaxFine("gpai", 1_000_000_000, true);
  test("GPAI penalties do not apply Art. 99(6) SME lower cap", p.applicableFine === 30_000_000);
}

// Tool-level: SME description contradiction fix
{
  const r = await callTool("euaiact_calculate_penalty", {
    violation_type: "prohibited",
    annual_turnover_eur: 50_000_000,
    is_sme: true,
  });
  const payload = structured(r);
  test(
    "SME response: tier_details.description says 'lower'",
    /lower/i.test(payload.tier_details.description),
  );
  test(
    "SME response: tier_details.description does NOT still say 'whichever is higher'",
    !/whichever is higher/i.test(payload.tier_details.description),
  );
  test(
    "SME response: comparative block present",
    typeof payload.comparative?.sme_applicable_fine_eur === "number",
  );
  test(
    "SME response: reduction_eur correctly computed",
    payload.comparative.reduction_eur ===
      payload.comparative.non_sme_applicable_fine_eur - payload.comparative.sme_applicable_fine_eur,
  );
  test(
    "SME response has no `disclaimer` field (branding slim)",
    !("disclaimer" in payload),
  );
}
{
  const r = await callTool("euaiact_calculate_penalty", {
    violation_type: "gpai",
    annual_turnover_eur: 1_000_000_000,
    is_sme: true,
  });
  const payload = structured(r);
  test("GPAI penalty tool uses Art. 101", payload.tier_details.article === "Art. 101");
  test("GPAI SME response still uses higher amount", payload.max_fine.applicable_fine_eur === 30_000_000);
  test("GPAI SME response explains no Art. 99(6) lower cap", /no Art\. 99\(6\)/i.test(payload.max_fine.explanation));
}

// ─── FAQ ────────────────────────────────────────────────────────────────────
console.log("\n❓ FAQ");
test("27 FAQ entries after the 1.7.3 harmonised standards and QMS entries", faqDatabase.length === 27);
test(
  "faq-21-gpai-flops-threshold present",
  faqDatabase.some((f) => f.id === "faq-21-gpai-flops-threshold"),
);
test(
  "faq-22-fria-credit-scoring present",
  faqDatabase.some((f) => f.id === "faq-22-fria-credit-scoring"),
);
test(
  "faq-23-chatbot-disclosure present",
  faqDatabase.some((f) => f.id === "faq-23-chatbot-disclosure"),
);
test(
  "faq-24-minimal-risk-examples present",
  faqDatabase.some((f) => f.id === "faq-24-minimal-risk-examples"),
);
{
  const r = await callTool("euaiact_answer_question", { question: "what is the FLOPs threshold for GPAI systemic risk" });
  test("answer_question: FLOPs question → faq-21", /10\^25|1e25|10\*\*25|1\.e\+25/i.test(structured(r).answer));
  test("answer_question response has no `source` field", !("source" in structured(r)));
}
{
  const r = await callTool("euaiact_answer_question", { question: "What are transparency obligations for chatbots and generated content under Article 50?" });
  test("FAQ transparency answer maps machine-readable marking to Art. 50(2)", /Art\. 50\(2\).*machine-readable|machine-readable.*Art\. 50\(2\)/s.test(structured(r).answer));
  test("FAQ transparency answer does not cite Art. 50(5) for marking", !/50\(5\).*machine-readable|machine-readable.*50\(5\)/s.test(structured(r).answer));
}
{
  // 1.6.2: the Art. 50(2) legacy transition has its own entry; general Art. 50 date questions stay
  // with faq-02, and the generic and transparency questions keep their routing and confidence.
  const r = await callTool("euaiact_answer_question", { question: "Is there a transition period for Article 50(2) marking?" });
  test("FAQ: the Art. 50(2) transition question reaches its own entry",
    structured(r).matched_question === "Synthetic-content generators under the Article 50(2) transition" && structured(r).confidence !== "low");
  test("FAQ: the transition answer carries 2 August 2026, 2 December 2026 and Art. 111(4)",
    /2 August 2026/.test(structured(r).answer) && /2 December 2026/.test(structured(r).answer) && /Art\. 111\(4\)/.test(structured(r).answer));
  test("FAQ results carry no lexbeam_url", !("lexbeam_url" in structured(r)));
  const date = structured(await callTool("euaiact_answer_question", { question: "When do the Article 50 obligations apply?" }));
  test("FAQ: the Art. 50 date question keeps its dated answer", /2 August 2026/.test(date.answer) && date.confidence !== "low");
  const chat = structured(await callTool("euaiact_answer_question", { question: "What are transparency obligations for chatbots and generated content under Article 50?" }));
  test("FAQ: the chatbot transparency question stays with faq-12 at high confidence",
    chat.matched_question === "What are transparency obligations for chatbots?" && chat.confidence === "high");
  const generic = structured(await callTool("euaiact_answer_question", { question: "What are the deadlines under the EU AI Act?" }));
  test("FAQ: the generic deadline question keeps high confidence", generic.confidence === "high");
  const c = await callTool("euaiact_classify_system", { description: "customer service chatbot" });
  test("classify results carry no lexbeam_url", !("lexbeam_url" in structured(c)));
}
{
  const art50 = articles.find((a) => a.number === "50")?.summary ?? "";
  test("Art. 50 summary states both conditions of the Art. 50(4) editorial exception",
    /human review or editorial control and a natural or legal person holds editorial responsibility/.test(art50));
  test("Art. 50 summary keeps the Art. 50(1) standard of a reasonably well-informed person",
    /reasonably well-informed, observant and circumspect/.test(art50));
  test("Art. 50 summary names the Art. 50(2) editing exception and the Art. 50(4) limit for artistic works",
    /assistive function for standard editing/.test(art50) && /evidently artistic, creative, satirical, fictional or analogous works/.test(art50));
  test("no FAQ answer shortens the Art. 50(1) standard to the circumstances alone",
    !faqDatabase.some((f) => /obvious from the circumstances/.test(f.answer)));
  for (const q of ["legacy GPAI transition", "legacy systems transition", "What does the AI Act say about systems already on the market?"]) {
    const m = structured(await callTool("euaiact_answer_question", { question: q }));
    test(`FAQ: "${q}" does not reach the Art. 50(2) transition entry`, !/Article 50\(2\) transition/.test(m.matched_question ?? ""));
  }
}
{
  const ids = transparencyTriggers.map((t) => t.id);
  test("Art. 50 transparency trigger ids are unique", new Set(ids).size === ids.length);
}

// ─── NEW TOOLS (v1.1.0) ────────────────────────────────────────────────────
console.log("\n🆕 NEW TOOLS");

// get_article
test("articles corpus has Art. 5", articles.some((a) => a.number === "5"));
test("findArticle('5') returns Art. 5", findArticle("5")?.number === "5");
test("findArticle('Art. 99') returns Art. 99", findArticle("Art. 99")?.number === "99");
test("findArticle('12') separates technical logging from retention duties", /Retention of automatically generated logs is dealt with separately/.test(findArticle("12")?.summary ?? ""));
test("findArticle('99') does not place GPAI fines under Art. 99(4)", !/GPAI obligations/.test(findArticle("99")?.summary ?? "") && /Art\. 101/.test(findArticle("99")?.summary ?? ""));
{
  const r = await callTool("euaiact_get_article", { article: "5" });
  const p = structured(r);
  test("get_article(5): available=true", p.available === true);
  // 1.4.4: links point at the consolidated version, so following the citation
  // shows the amended law rather than the superseded original text.
  test("get_article(5): links the consolidated text", p.eurlex_url.includes("CELEX:02024R1689-20260727"));
  test("get_article(5): title mentions prohibited", /prohibit/i.test(p.article.title));
}
{
  const r = await callTool("euaiact_get_article", { article: "201" });
  test("get_article(201): unavailable with eurlex fallback", structured(r).available === false && structured(r).eurlex_url.length > 0);
}

// gpai_systemic
{
  const r = await callTool("euaiact_check_gpai_systemic_risk", { training_flops: 2e25 });
  const p = structured(r);
  test("gpai 2e25: crosses threshold", p.crosses_flops_threshold === true);
  test("gpai 2e25: systemic designation", p.systemic_risk_designation === "threshold_met");
  test("gpai 2e25: is systemic true", p.is_gpai_with_systemic_risk === true);
  test("gpai 2e25: Art. 55 obligations returned", p.systemic_risk_obligations_art_55.length > 0);
  test("gpai 2e25: Art. 53 baseline present", p.baseline_obligations_art_53.length > 0);
  test("gpai 2e25: notification duty mentions 2 weeks", /two weeks/i.test(p.notification_duty));
}
{
  const r = await callTool("euaiact_check_gpai_systemic_risk", { training_flops: 1e23 });
  const p = structured(r);
  test("gpai 1e23: below threshold", p.crosses_flops_threshold === false);
  test("gpai 1e23: no Art. 55 obligations", p.systemic_risk_obligations_art_55.length === 0);
}
{
  const r = await callTool("euaiact_check_gpai_systemic_risk", { commission_designated: true });
  test("gpai commission_designated: systemic true", structured(r).is_gpai_with_systemic_risk === true);
}

// art6_exception
{
  const r = await callTool("euaiact_assess_art6_3_exception", {
    annex_iii_number: 4,
    performs_profiling: true,
    narrow_procedural_task: true,
  });
  const p = structured(r);
  test("art6: profiling blocks exception", p.exception_available === false && p.profiling_blocks_exception === true);
  test("art6: reason mentions profiling", /profiling/i.test(p.reasoning));
}
{
  const r = await callTool("euaiact_assess_art6_3_exception", {
    performs_profiling: false,
    no_significant_risk_to_health_safety_fundamental_rights: true,
    narrow_procedural_task: true,
    documented_assessment: true,
  });
  const p = structured(r);
  test("art6: narrow procedural + no profiling + documented → available", p.exception_available === true);
  test("art6: Art. 49(2) registration duty mentioned", /49\(2\)/.test(p.registration_duty));
}
{
  const r = await callTool("euaiact_assess_art6_3_exception", {
    performs_profiling: false,
    narrow_procedural_task: true,
    documented_assessment: true,
  });
  const p = structured(r);
  test("art6: narrow task without no-significant-risk gate → unavailable", p.exception_available === false);
  test("art6: no-significant-risk gate absence is explained", /significant risk/i.test(p.reasoning));
}
{
  const r = await callTool("euaiact_assess_art6_3_exception", {
    performs_profiling: false,
  });
  test("art6: no conditions asserted → unavailable", structured(r).exception_available === false);
}

// annex_iv checklist
test("annexIVItems has 9 items", annexIVItems.length === 9);
{
  const r = await callTool("euaiact_annex_iv_checklist", {});
  const p = structured(r);
  test("annex_iv default: 9 items", p.total_items === 9);
  test("annex_iv default: no markdown field", p.checklist_markdown === undefined);
}
{
  const r = await callTool("euaiact_annex_iv_checklist", { format: "checklist", sme_simplified: true });
  const p = structured(r);
  test("annex_iv checklist format: markdown present", typeof p.checklist_markdown === "string" && p.checklist_markdown.includes("# Annex IV"));
  test("annex_iv checklist format: SME note present", typeof p.sme_note === "string" && p.sme_note.includes("simplified"));
}

// ─── BRANDING / INSTRUCTIONS ───────────────────────────────────────────────
console.log("\n🏷️ BRANDING + INSTRUCTIONS");
test("BRANDING.source still mentions Lexbeam", BRANDING.source.includes("Lexbeam"));
test("SERVER_INSTRUCTIONS contains disclaimer", /not legal advice/i.test(SERVER_INSTRUCTIONS));
test("SERVER_INSTRUCTIONS mentions Lexbeam attribution", /Lexbeam/.test(SERVER_INSTRUCTIONS));
test("SERVER_INSTRUCTIONS references get_article tool", /get_article/.test(SERVER_INSTRUCTIONS));

// ─── SERVER WIRING ─────────────────────────────────────────────────────────
console.log("\n🔌 SERVER WIRING");
{
  const srv = createServer();
  test("createServer returns an McpServer instance", typeof srv === "object");
  test("assessment is registered as tool 10 after the nine atomic tools",
    Object.keys(srv._registeredTools).join(",") === [
      "euaiact_classify_system",
      "euaiact_check_deadlines",
      "euaiact_get_obligations",
      "euaiact_answer_question",
      "euaiact_calculate_penalty",
      "euaiact_get_article",
      "euaiact_check_gpai_systemic_risk",
      "euaiact_assess_art6_3_exception",
      "euaiact_annex_iv_checklist",
      "euaiact_assess_system",
    ].join(","));
}

// ─── 1.4.4 REGRESSIONS (batch 2: classifier, GPAI, FAQ, penalties, obligations)
console.log("\n🩹 1.4.4 REGRESSIONS");
{
  // Classifier: "minimal" is reachable, and a complete negative signal set earns it.
  const ALL_FALSE = {
    domain: "other", uses_biometrics: false, biometric_sole_purpose_verification: false,
    biometric_remote_identification: false, biometric_realtime: false, biometric_law_enforcement: false,
    biometric_publicly_accessible_space: false, is_safety_component_of_regulated_product: false,
    requires_third_party_conformity_assessment: false, affects_fundamental_rights: false,
    targets_children_or_vulnerable: false, generates_synthetic_content: false,
    interacts_with_natural_persons: false, performs_emotion_recognition_workplace_or_school: false,
    performs_social_scoring: false, social_scoring_unrelated_context: false,
    social_scoring_unjustified_or_disproportionate: false,
    performs_social_scoring_by_public_authority: false,
  };
  const rMin = structured(await callTool("euaiact_classify_system", { description: "email spam filter", signals: ALL_FALSE }));
  test("classify: complete negative signal set returns minimal", rMin.risk_classification === "minimal");
  test("classify: complete negative signal set is high confidence", rMin.confidence === "high");
  test("classify: minimal cites Art. 95 codes of conduct", rMin.relevant_articles.includes("Art. 95"));
  test("classify: minimal caveat does not claim limited information", !/limited information/i.test(rMin.caveat ?? ""));

  const rTwo = structured(await callTool("euaiact_classify_system", { signals: { uses_biometrics: false, performs_social_scoring: false } }));
  test("classify: two negatives alone are NOT minimal", rTwo.risk_classification !== "minimal");
  test("classify: signals-present empty-input caveat is honest", !/No description or signals provided/.test(rTwo.caveat ?? ""));

  // e-gate canonical case: 1:1 verification excluded from Annex III(1)(a)
  const rGateSig = structured(await callTool("euaiact_classify_system", { signals: { uses_biometrics: true, biometric_sole_purpose_verification: true } }));
  // Cross-model round 3: the exclusion answers ONE question and must not
  // overclaim an overall "minimal"; it states not-high-risk-under-III(1)(a).
  test("classify: verification exclusion is scoped, not minimal", rGateSig.risk_classification === "insufficient_information" && rGateSig.relevant_articles.includes("Annex III(1)(a)") && /Not high-risk under Annex III\(1\)\(a\)/.test(rGateSig.obligations_summary));
  const rGateTxt = structured(await callTool("euaiact_classify_system", { description: "airport e-gate that matches a traveller face against their passport photo to verify the claimed identity", signals: { uses_biometrics: true } }));
  test("classify: e-gate description alone reaches the exclusion", /Not high-risk under Annex III\(1\)\(a\)/.test(rGateTxt.obligations_summary) && rGateTxt.risk_classification !== "high-risk");
  const rWatch = structured(await callTool("euaiact_classify_system", { description: "camera system that scans faces in the terminal to identify persons on a watchlist", signals: { uses_biometrics: true } }));
  test("classify: watchlist identification is NOT excluded as verification", rWatch.risk_classification !== "minimal");

  // Cross-model round 3 blockers, pinned as regressions:
  const P8 = { uses_biometrics: false, performs_social_scoring: false, generates_synthetic_content: false, interacts_with_natural_persons: false, is_safety_component_of_regulated_product: false, affects_fundamental_rights: false, targets_children_or_vulnerable: false, performs_emotion_recognition_workplace_or_school: false };
  const rB1 = structured(await callTool("euaiact_classify_system", { description: "AI system that ranks and shortlists job applicants for recruitment", signals: P8 }));
  test("blocker: partial negative signals cannot override risky text (recruitment)", rB1.risk_classification === "high-risk" && rB1.basis === "text");
  const rB2 = structured(await callTool("euaiact_classify_system", { description: "system deciding eligibility for essential public assistance benefits", signals: P8 }));
  test("blocker: partial negative signals cannot override risky text (benefits)", rB2.risk_classification === "high-risk");
  const COMPLETE_ROUTE_NEGATIVES = {
    domain: "other", uses_biometrics: false, biometric_sole_purpose_verification: false,
    biometric_remote_identification: false, biometric_realtime: false,
    biometric_law_enforcement: false, biometric_publicly_accessible_space: false,
    is_safety_component_of_regulated_product: false,
    requires_third_party_conformity_assessment: false,
    generates_synthetic_content: false, interacts_with_natural_persons: false,
    performs_emotion_recognition_workplace_or_school: false, performs_social_scoring: false,
    social_scoring_unrelated_context: false,
    social_scoring_unjustified_or_disproportionate: false,
  };
  const rStructuredDominance = structured(await callTool("euaiact_classify_system", {
    description: "Format job application documents into a consistent layout without ranking, filtering, scoring, or evaluating candidates",
    use_case: "Document formatting for job application files without candidate evaluation",
    signals: COMPLETE_ROUTE_NEGATIVES,
  }));
  test("classify: complete structured negatives dominate recruitment vocabulary",
    rStructuredDominance.risk_classification === "minimal" &&
    rStructuredDominance.basis === "signals");
  const rB3 = structured(await callTool("euaiact_classify_system", { description: "scans faces in the terminal to identify persons on a watchlist", signals: { uses_biometrics: true, biometric_sole_purpose_verification: true } }));
  test("blocker: verification signal contradicted by identification text", rB3.risk_classification === "insufficient_information" && /CONTRADICTED|contradiction|mutually exclusive/i.test(JSON.stringify(rB3)));

  // Citation hygiene: no duplicates in any classify output
  const rCv = structured(await callTool("euaiact_classify_system", { description: "AI system that screens and ranks CVs for recruitment shortlisting", signals: { domain: "employment" } }));
  test("classify: relevant_articles carries no duplicates", new Set(rCv.relevant_articles).size === rCv.relevant_articles.length);
  test("classify: CV screening still high-risk high confidence", rCv.risk_classification === "high-risk" && rCv.confidence === "high");

  // GPAI: abstention instead of a confident false negative
  const gNone = structured(await callTool("euaiact_check_gpai_systemic_risk", {}));
  test("gpai: no inputs -> undetermined, not a negative", gNone.systemic_risk_designation === "undetermined" && gNone.is_gpai_with_systemic_risk === null && gNone.crosses_flops_threshold === null);
  test("gpai: undetermined says do-not-treat-as-negative", /not.*negative finding/i.test(gNone.notification_duty));
  const gOver = structured(await callTool("euaiact_check_gpai_systemic_risk", { training_flops: 3e25 }));
  test("gpai: 3e25 crosses", gOver.is_gpai_with_systemic_risk === true);
  const gAt = structured(await callTool("euaiact_check_gpai_systemic_risk", { training_flops: 1e25 }));
  test("gpai: adjudicated boundary treats exactly 1e25 as threshold met", gAt.crosses_flops_threshold === true && gAt.is_gpai_with_systemic_risk === true);
  const gDesig = structured(await callTool("euaiact_check_gpai_systemic_risk", { commission_designated: true }));
  test("gpai: designation alone establishes systemic risk", gDesig.is_gpai_with_systemic_risk === true && gDesig.systemic_risk_designation === "commission_designated");

  // FAQ: verbatim echo, visible match, correct routing, abstention
  const fDl = structured(await callTool("euaiact_answer_question", { question: "What are the deadlines under the EU AI Act?" }));
  test("faq: echoes the caller's question verbatim", fDl.question === "What are the deadlines under the EU AI Act?");
  test("faq: names the matched entry separately", typeof fDl.matched_question === "string" && fDl.matched_question.length > 0);
  test("faq: deadline question gets a dated answer", /2 December 2027|2027/.test(fDl.answer));
  const fNone = structured(await callTool("euaiact_answer_question", { question: "completely unrelated question about bananas" }));
  test("faq: unrelated question abstains with tool pointers", fNone.confidence === "low" && /euaiact_check_deadlines/.test(fNone.answer));
  // Cross-model round 3 routing regressions, pinned:
  const fTier = structured(await callTool("euaiact_answer_question", { question: "Which risk tier is an image generation model?" }));
  test("faq: image-model tier question reaches classification", fTier.matched_question?.includes("classify") && fTier.confidence !== "low");
  const fCop = structured(await callTool("euaiact_answer_question", { question: "What does the AI Act mean for our employees using Copilot?" }));
  test("faq: employees-copilot question reaches faq-09", /ChatGPT\/Copilot/.test(fCop.matched_question ?? "") && fCop.confidence !== "low");
  const fReg = structured(await callTool("euaiact_answer_question", { question: "Do I need to register my Annex III system in the EU database?" }));
  test("faq: registration question reaches faq-19", /register/.test(fReg.matched_question ?? "") && fReg.confidence !== "low");
  const fPost = structured(await callTool("euaiact_answer_question", { question: "Is the AI Act postponed by the Digital Omnibus?" }));
  test("faq: postponement question reaches the Omnibus entry", /Omnibus/.test(fPost.matched_question ?? "") && fPost.confidence !== "low");
  // Codex prompt-D exact remaining probe, pinned verbatim:
  const fPostD = structured(await callTool("euaiact_answer_question", { question: "Did the Digital Omnibus postpone the high-risk dates?" }));
  test("faq: omnibus-postponed-high-risk-dates reaches faq-18, not faq-02", /Omnibus/.test(fPostD.matched_question ?? "") && !/by when/.test(fPostD.matched_question ?? "") && fPostD.confidence !== "low");

  // Penalties: input guards live in the schema (the SDK validates before the
  // handler runs; the test harness bypasses it, so assert at schema level).
  test("penalty: negative turnover is rejected", !penaltiesInputSchema.safeParse({ violation_type: "prohibited", annual_turnover_eur: -1000000000, is_sme: true }).success);
  test("penalty: non-finite turnover is rejected", !penaltiesInputSchema.safeParse({ violation_type: "prohibited", annual_turnover_eur: 1e999 }).success);
  test("penalty: is_smc input parses", penaltiesInputSchema.safeParse({ violation_type: "high_risk", annual_turnover_eur: 1e9, is_smc: true }).success);
  const pSmcHr = structured(await callTool("euaiact_calculate_penalty", { violation_type: "high_risk", annual_turnover_eur: 1e9, is_smc: true }));
  test("penalty: SMC gets lower-of on the 99(4) tier", pSmcHr.max_fine.applicable_fine_eur === 15000000);
  const pSmcPro = structured(await callTool("euaiact_calculate_penalty", { violation_type: "prohibited", annual_turnover_eur: 1e9, is_smc: true }));
  test("penalty: SMC gets NO cap on the 99(3) prohibited tier", pSmcPro.max_fine.applicable_fine_eur === 70000000 && /99\(6a\)/.test(pSmcPro.max_fine.explanation));
  const pSme = structured(await callTool("euaiact_calculate_penalty", { violation_type: "prohibited", annual_turnover_eur: 1e9, is_sme: true }));
  test("penalty: SME still capped on 99(3)", pSme.max_fine.applicable_fine_eur === 35000000);

  // Obligations: citation carries the correct mechanism per article class
  const ob = structured(await callTool("euaiact_get_obligations", { risk_level: "high-risk", role: "provider", high_risk_source: "annex_iii" }));
  const ob43 = ob.obligations.find((o) => o.article === "Art. 43");
  const ob9 = ob.obligations.find((o) => o.article === "Art. 9");
  test("obligations: Art. 43 states formal date + practical trigger", !!ob43 && /formally applies since 2 August 2026/.test(ob43.details) && /Art\. 113\(3\)\(c\)\(i\)/.test(ob43.details));
  test("obligations: Art. 43 no longer claims direct 113(3)(c) deferral", !!ob43 && !/per Art\. 113\(3\)\(c\) as amended/.test(ob43.details));
  test("obligations: Art. 9 cites 113(3)(c)(i) directly (Sections 1-3)", !!ob9 && /per Art\. 113\(3\)\(c\)\(i\) as amended/.test(ob9.details));
  const obDep = structured(await callTool("euaiact_get_obligations", { risk_level: "high-risk", role: "deployer", high_risk_source: "annex_iii" }));
  const ob86 = obDep.obligations.find((o) => o.article === "Art. 86");
  test("obligations: deployer Art. 86 (if present) uses the practical-trigger wording", !ob86 || /formally applies since 2 August 2026/.test(ob86.details));
}

// ─── 1.4.4 REGRESSIONS (batch 3: article corpus, links, carve-outs, reuse wording)
console.log("\n📖 1.4.4 REGRESSIONS: ARTICLE CORPUS");
{
  const { articles } = await import("./dist/knowledge/articles.js");
  test("corpus: 29 article summaries including Art. 4a and Art. 40", articles.length === 29 && articles.some((a) => a.number === "4a") && articles.some((a) => a.number === "40"));
  test("corpus: every link points at the consolidated text", articles.every((a) => a.eurlex_url.includes("CELEX:02024R1689-20260727")));

  const a4a = structured(await callTool("euaiact_get_article", { article: "4a" }));
  test("get_article(4a): available with bias-detection content", a4a.available === true && /bias detection/i.test(a4a.article.summary));
  test("get_article(4a): names the deleted Art. 10(5) origin", /Art\. 10\(5\)/.test(a4a.article.summary));

  const a5 = structured(await callTool("euaiact_get_article", { article: "5" }));
  test("get_article(5): carries (ba) and (bb) with the 2 Dec 2026 date", /\(ba\)/.test(a5.article.summary) && /\(bb\)/.test(a5.article.summary) && /2 December 2026/.test(a5.article.summary));
  test("get_article(5): carries the Art. 5(1a)/(1b) qualifications", /5\(1a\)/.test(a5.article.summary) && /5\(1b\)/.test(a5.article.summary));

  const a6 = structured(await callTool("euaiact_get_article", { article: "6" }));
  test("get_article(6): carries the Art. 6(1a)-(1c) narrowing", /6\(1a\)/.test(a6.article.summary) && /6\(1c\)/.test(a6.article.summary) && /radio spectrum/.test(a6.article.summary));

  const a10 = structured(await callTool("euaiact_get_article", { article: "10" }));
  test("get_article(10): states the Art. 10(5) deletion and Art. 4a move", /deleted/.test(a10.article.summary) && /Art\. 4a/.test(a10.article.summary));

  const a99 = structured(await callTool("euaiact_get_article", { article: "99" }));
  test("get_article(99): includes point (da) and the 99(6a) SMC rule", /\(da\)/.test(a99.article.summary) && /99\(6a\)/.test(a99.article.summary));

  const exc = structured(await callTool("euaiact_assess_art6_3_exception", { performs_profiling: true, narrow_procedural_task: true, no_significant_risk_to_health_safety_fundamental_rights: true }));
  test("art6-exception: profiling refusal cites the THIRD subparagraph", /third subparagraph/.test(JSON.stringify(exc)) && !/second subparagraph/.test(JSON.stringify(exc)));

  const { annexIIICategories } = await import("./dist/knowledge/annex-iii.js");
  const cat5 = annexIIICategories.find((c) => c.number === 5);
  test("annex III(5): financial-fraud carve-out present", /detecting financial fraud/.test(cat5.description));

  const { SERVER_INSTRUCTIONS } = await import("./dist/constants.js");
  test("reuse wording: no bare public-domain claim in server instructions", !/public.domain/i.test(SERVER_INSTRUCTIONS) && /2011\/833\/EU/.test(SERVER_INSTRUCTIONS));
}

// ─── AUDITED TRUTH CORRECTIONS ─────────────────────────────────────────────
console.log("\n🔒 AUDITED TRUTH CORRECTIONS");
{
  const bundle = readFileSync("dist/server.js", "utf8");
  const readme = readFileSync("README.md", "utf8");
  const changelog = readFileSync("CHANGELOG.md", "utf8");

  test("truth M015: risk resource scopes Art. 50 by actor and paragraph",
    bundle.includes("Art. 50 contains paragraph-specific duties") && bundle.includes("Apply the actor, scope, and exceptions in the relevant paragraph"));
  test("truth M016: minimal label preserves independently triggered duties",
    bundle.includes("No higher-tier obligation is identified from this risk label alone") && bundle.includes("Art. 4") && bundle.includes("Art. 95 codes of conduct are voluntary"));

  const bb = prohibitedPractices.find((practice) => practice.id === "art5-1bb")?.description ?? "";
  test("truth M029: Art. 5(1b) is limited to point (ba)",
    bb.includes("Art. 5(1b) does not apply to point (bb)") && bb.includes("qualifies point (ba) only"));

  const healthcare = faqDatabase.find((entry) => entry.id === "faq-15-healthcare")?.answer ?? "";
  test("truth M063: healthcare answer requires an Art. 6 or Annex III route",
    healthcare.includes("third-party-conformity") && healthcare.includes("Annex III(5)(d)") && healthcare.includes("not high-risk merely because"));

  const penalties = faqDatabase.find((entry) => entry.id === "faq-16-penalties")?.answer ?? "";
  test("truth M061: penalties answer limits the 15M tier to enumerated Art. 99(4) duties",
    penalties.includes("violations enumerated in Art. 99(4)") && penalties.includes("small mid-caps only for paragraphs 4 and 5"));

  const registration = faqDatabase.find((entry) => entry.id === "faq-19-registration")?.answer ?? "";
  test("truth M062: registration answer is not a blanket high-risk rule",
    registration.includes("except a system in Annex III point 2") && registration.includes("not a blanket registration rule"));

  test("truth M064: disclaimer asks for official-source verification",
    readme.includes("verified against current official sources") && readme.includes("qualified local counsel") && !readme.includes("not Rechtsberatung im Sinne"));
  test("truth M073: historical backstop wording is corrected",
    changelog.includes("makes both dates unconditional") && !changelog.includes("Both are backstop dates; a Commission decision"));
  test("truth M074: changelog preserves the Art. 5 qualifier split",
    changelog.includes("Art. 5(1a) applies to both points; Art. 5(1b) qualifies point (ba) only"));
  test("truth M078: changelog names the profiling block as the third subparagraph",
    changelog.includes("profiling block (Art. 6(3), third subparagraph)"));

  const annex = structured(await callTool("euaiact_annex_iv_checklist", { format: "checklist" }));
  test("truth M080: Annex IV output labels implementation prompts as non-binding",
    annex.guidance_note.includes("non-binding implementation prompts") && annex.checklist_markdown.includes(annex.guidance_note));

  const a73 = articles.find((entry) => entry.number === "73")?.summary ?? "";
  test("truth M082: Art. 73 two-day route carries the Art. 3(49)(b) threshold",
    a73.includes("serious and irreversible disruption of the management or operation of critical infrastructure under Art. 3(49)(b)"));

  const articleTool = readFileSync("dist/tools/article.js", "utf8");
  test("truth grounding: article summaries cannot be quoted as statutory text",
    articleTool.includes("The summary is not statutory text") &&
    bundle.includes("Do not quote the summary as statutory text") &&
    !articleTool.includes("quote article text with a link") &&
    !bundle.includes("fetch the text and EUR-Lex URL"));
}

// ─── AGENT JOURNEYS (the ten end-to-end navigation tasks from 2026-08-06) ──
// Each journey is what a consuming agent actually does: a question, one or two
// chained tool calls, and an answer it can act on. These caught 4 failures the
// per-tool tests missed; they run on every build so the surface cannot regress
// tool-by-tool while breaking end-to-end.
console.log("\n🧭 AGENT JOURNEYS");
{
  // J1: CV screening - what and by when
  const j1c = structured(await callTool("euaiact_classify_system", { description: "AI system that screens and ranks CVs for recruitment shortlisting", signals: { domain: "employment" } }));
  const j1o = structured(await callTool("euaiact_get_obligations", { risk_level: "high-risk", role: "provider", high_risk_source: "annex_iii" }));
  test("J1 CV screening: high-risk, dated obligations", j1c.risk_classification === "high-risk" && j1o.obligations.length > 0 && j1o.obligations.some((o) => o.deadline === "2027-12-02"));

  // J2: chatbot transparency
  const j2 = structured(await callTool("euaiact_classify_system", { description: "customer service chatbot that talks to our users", signals: { interacts_with_natural_persons: true } }));
  test("J2 chatbot: limited risk with Art. 50(1)", j2.risk_classification === "limited" && j2.relevant_articles.includes("Art. 50(1)"));

  // J3: FRIA via FAQ
  const j3 = structured(await callTool("euaiact_answer_question", { question: "We are a private bank deploying credit scoring. Do we need a FRIA?" }));
  test("J3 FRIA: answers the FRIA question with Art. 27", /FRIA|Article 27|Art\. 27/.test(j3.answer) && j3.question.includes("private bank"));

  // J4: maximum fine for an Art. 5 breach
  const j4 = structured(await callTool("euaiact_calculate_penalty", { violation_type: "prohibited", annual_turnover_eur: 500000000, is_sme: false }));
  test("J4 penalty: 35M for prohibited at 500M turnover", j4.max_fine.applicable_fine_eur === 35000000);

  // J5: GPAI at 3e25 FLOPs
  const j5 = structured(await callTool("euaiact_check_gpai_systemic_risk", { training_flops: 3e25 }));
  test("J5 GPAI 3e25: systemic with Art. 55 obligations", j5.is_gpai_with_systemic_risk === true && j5.systemic_risk_obligations_art_55.length > 0);

  // J6: airport e-gate (canonical Annex III(1)(a) exclusion)
  const j6 = structured(await callTool("euaiact_classify_system", { description: "airport e-gate that matches a traveller face against their passport photo to verify the claimed identity", signals: { uses_biometrics: true } }));
  test("J6 e-gate: scoped exclusion, never high-risk", /Not high-risk under Annex III\(1\)\(a\)/.test(j6.obligations_summary) && j6.risk_classification !== "high-risk" && j6.risk_classification !== "minimal" && j6.relevant_articles.includes("Annex III(1)(a)"));

  // J7: when do Annex III obligations apply (asked naturally, via FAQ)
  const j7 = structured(await callTool("euaiact_answer_question", { question: "When do the high-risk obligations for Annex III systems apply?" }));
  test("J7 deadlines: dated answer to the natural-language question", /2 December 2027/.test(j7.answer) && j7.question === "When do the high-risk obligations for Annex III systems apply?");

  // J8: grounded citation for Art. 113
  const j8 = structured(await callTool("euaiact_get_article", { article: "113" }));
  test("J8 grounding: summary says 2027 AND the link shows the same law", /2 December 2027/.test(j8.article.summary) && j8.eurlex_url.includes("02024R1689-20260727"));

  // J9: deployer of an Annex III system
  const j9 = structured(await callTool("euaiact_get_obligations", { risk_level: "high-risk", role: "deployer", high_risk_source: "annex_iii" }));
  test("J9 deployer: obligations returned incl. Art. 26", j9.obligations.length >= 5 && j9.obligations.some((o) => /Art\. 26/.test(o.article)));

  // J10: nudification app (enacted Art. 5(1)(ba))
  const j10 = structured(await callTool("euaiact_classify_system", { description: "app that generates non-consensual intimate images of real people from their photos" }));
  test("J10 nudification: prohibited under Art. 5(1)(ba)", j10.risk_classification === "prohibited" && j10.relevant_articles.includes("Art. 5(1)(ba)"));
}

// ─── 1.5 ASSESS SYSTEM CONTRACT ────────────────────────────────────────────
console.log("\n🧩 ASSESS SYSTEM 1.5");
{
  const fixtureRoot = "tests/fixtures/assess-system";
  const goldenRoot = "tests/golden";
  const loadJson = (path) => JSON.parse(readFileSync(path, "utf8"));
  const loadProfile = (name) => loadJson(join(fixtureRoot, name));
  const runAssessment = async (name) =>
    structured(await callTool("euaiact_assess_system", loadProfile(name)));
  const profileFact = (fact_id, value, verification = "caller_asserted") => ({
    fact_id,
    value,
    origin: verification === "evidence_linked"
      ? "cited_evidence"
      : "explicit_structured_input",
    verification,
    evidence_reference_ids: [],
  });

  const high = await runAssessment("contract-high-risk.json");
  test("assess: clear Annex III system is high-risk",
    high.status === "determined" &&
    high.legal_classification.routes.some((route) => route.route === "high_risk"));
  test("assess: classification does not imply readiness",
    high.implementation_readiness.readiness_state === "evidence_missing" &&
    high.implementation_readiness.is_regulatory_approval === false);

  const minimal = await runAssessment("minimal-complete.json");
  test("assess: clear minimal route requires complete negative facts",
    minimal.status === "determined" &&
    minimal.legal_classification.routes.length === 1 &&
    minimal.legal_classification.routes[0].route === "minimal");

  const prohibited = await runAssessment("prohibited-social-scoring.json");
  test("assess: prohibited-practice hit is preserved",
    prohibited.status === "determined" &&
    prohibited.legal_classification.routes.some((route) => route.route === "prohibited"));

  const sparse = await runAssessment("contract-sparse.json");
  test("assess: decisive missing fact abstains instead of guessing",
    sparse.status === "undetermined" &&
    sparse.legal_classification.status === "undetermined" &&
    sparse.legal_classification.routes.length === 0 &&
    sparse.missing_facts.some((fact) => fact.missing_fact_id === "missing.intended-purpose" && fact.decisive));
  test("assess: sparse profile enumerates each affected block",
    sparse.missing_facts.some((fact) => fact.affected_blocks.includes("legal_classification")) &&
    sparse.missing_facts.some((fact) => fact.affected_blocks.includes("impact")) &&
    sparse.missing_facts.some((fact) => fact.affected_blocks.includes("implementation_readiness")));
  const missingPurposeProfile = loadProfile("minimal-complete.json");
  delete missingPurposeProfile.intended_use;
  delete missingPurposeProfile.annex_iii.purpose;
  const missingPurpose = structured(await callTool("euaiact_assess_system", missingPurposeProfile));
  test("assess: decisive missing fact propagates to every named block",
    missingPurpose.missing_facts.some((fact) =>
      fact.missing_fact_id === "missing.intended-purpose" &&
      fact.decisive &&
      fact.affected_blocks.includes("impact")) &&
    missingPurpose.impact.status === "undetermined" &&
    missingPurpose.impact.inherent_impact === null &&
    missingPurpose.impact.residual_impact === null);
  test("assess: omitted jurisdiction is disclosed instead of defaulting to EU",
    sparse.missing_facts.some((fact) => fact.missing_fact_id === "missing.legal.jurisdiction") &&
    sparse.findings.every((finding) => finding.scope.jurisdictions.join(",") === "unspecified"));

  const nonEuProfile = loadProfile("minimal-complete.json");
  nonEuProfile.geography.jurisdictions[0].value = "United States";
  nonEuProfile.geography.used_in_eu.value = false;
  const nonEu = structured(await callTool("euaiact_assess_system", nonEuProfile));
  test("assess: non-EU geography without an EU nexus fact fails closed",
    nonEu.legal_classification.status === "undetermined" &&
    nonEu.missing_facts.some((fact) => fact.missing_fact_id === "missing.legal.jurisdiction"));

  const notApplicable = await runAssessment("contract-not-applicable.json");
  test("assess: definition-boundary result uses the Chapter I application date",
    notApplicable.status === "not_applicable" &&
    notApplicable.findings[0].provenance[0].operative_date === "2025-02-02");

  const lowImpactHighRisk = await runAssessment("high-risk-low-impact-controlled.json");
  test("assess: low impact never erases legal high-risk classification",
    lowImpactHighRisk.impact.inherent_impact.description.includes("limited decision influence") &&
    lowImpactHighRisk.impact.does_not_alter_legal_classification === true &&
    lowImpactHighRisk.legal_classification.routes.some((route) => route.route === "high_risk"));
  test("assess: evidence matching is conservative and duty-category specific",
    lowImpactHighRisk.implementation_readiness.applicable_duties
      .filter((duty) => duty.evidence_state === "documented")
      .map((duty) => duty.duty_id)
      .join(",") === "duty.provider.art.9.risk.management");

  const multiRoute = await runAssessment("high-risk-plus-transparency.json");
  test("assess: legal routes are independently retained",
    multiRoute.legal_classification.routes.map((route) => route.route).join(",") ===
      "high_risk,transparency_duty");
  test("assess: Annex III high-risk output discloses the frozen Art. 6(3) limit",
    multiRoute.legal_classification.limitations.some((limitation) =>
      limitation.includes("no no-significant-risk predicate")));
  test("assess: provider chatbot readiness does not inherit Article 50(2)",
    multiRoute.implementation_readiness.applicable_duties.some(
      (duty) => duty.exact_provision === "Art. 50(1)" && duty.actor_roles.includes("provider"),
    ) &&
    !multiRoute.implementation_readiness.applicable_duties.some(
      (duty) => duty.exact_provision === "Art. 50(2)" && duty.actor_roles.includes("provider"),
    ));

  const deepfakeReadiness = await runAssessment("transparency-deepfake.json");
  test("assess: deepfake readiness retains only triggered Article 50 paragraphs per actor",
    deepfakeReadiness.implementation_readiness.applicable_duties
      .filter((duty) => duty.exact_provision.startsWith("Art. 50"))
      .map((duty) => `${duty.actor_roles[0]}:${duty.exact_provision}`)
      .sort()
      .join(",") === "deployer:Art. 50(4),provider:Art. 50(2)");

  const baProfile = loadProfile("transparency-deepfake.json");
  baProfile.article_5_prohibitions = {
    operation: profileFact("fact.article5.ba.operation", "generation"),
    ba_realistic_intimate_or_sexually_explicit_material_of_identifiable_person:
      profileFact("fact.article5.ba.material", true),
    ba_required_consent_present: profileFact("fact.article5.ba.consent", false),
    ba_manipulation_increases_intimate_exposure:
      profileFact("fact.article5.ba.increased-exposure", true),
    ba_manipulation_alters_sexually_explicit_activity:
      profileFact("fact.article5.ba.alters-activity", false),
    provider_generation_or_manipulation_is_intended_purpose:
      profileFact("fact.article5.provider.intended", true),
    provider_foreseeable_and_reproducible_outcome_without_significant_modification:
      profileFact("fact.article5.provider.foreseeable", true),
    provider_reasonable_and_adequate_safeguards_present:
      profileFact("fact.article5.provider.safeguards", false),
    deployer_uses_for_generation_or_manipulation_purpose:
      profileFact("fact.article5.deployer.purpose", true),
  };
  const ba = structured(await callTool("euaiact_assess_system", baProfile));
  const baLegal = ba.findings.filter((finding) => finding.block === "legal_classification");
  test("MIGRATION-002 holdout.03: ba emits prospective provider and deployer prohibition branches",
    ba.status === "determined" &&
    ba.legal_classification.routes.some((route) =>
      route.route === "prohibited" &&
      route.actor_roles.join(",") === "deployer,provider") &&
    baLegal.some((finding) =>
      finding.scope.actors.join(",") === "provider" &&
      finding.provenance.some((item) =>
        item.exact_provision === "Article 5(1a)(a)(i)" &&
        item.operative_date === "2026-12-02")) &&
    baLegal.some((finding) =>
      finding.scope.actors.join(",") === "deployer" &&
      finding.provenance.some((item) => item.exact_provision === "Article 5(1a)(b)")));
  test("MIGRATION-002 holdout.03: ba evaluates 5(1b) and keeps Article 50 actor-specific",
    baLegal.some((finding) =>
      finding.determination === "does_not_apply" &&
      finding.provenance.some((item) => item.exact_provision === "Article 5(1b)")) &&
    baLegal
      .filter((finding) => finding.provenance.some((item) => item.exact_provision.startsWith("Article 50")))
      .map((finding) => `${finding.scope.actors.join(",")}:${finding.provenance[0].exact_provision}`)
      .sort()
      .join(",") === "deployer:Article 50(4),provider:Article 50(2)" &&
    ba.implementation_readiness.applicable_duties
      .filter((duty) => duty.exact_provision.startsWith("Art. 50"))
      .map((duty) => `${duty.actor_roles.join(",")}:${duty.exact_provision}`)
      .sort()
      .join(",") === "deployer:Art. 50(4),provider:Art. 50(2)" &&
    ba.legal_classification.limitations.some((limitation) => limitation.includes("Article 111(4)")));

  const bbProfile = loadProfile("transparency-deepfake.json");
  bbProfile.transparency.deep_fake_content.value = false;
  bbProfile.article_5_prohibitions = {
    operation: profileFact("fact.article5.bb.operation", "generation"),
    bb_directive_2011_93_category:
      profileFact("fact.article5.bb.directive-category", "article_2_c_iv"),
    bb_without_right_defence_applies_under_national_law:
      profileFact("fact.article5.bb.without-right-defence", false),
    provider_generation_or_manipulation_is_intended_purpose:
      profileFact("fact.article5.bb.provider.intended", true),
    provider_foreseeable_and_reproducible_outcome_without_significant_modification:
      profileFact("fact.article5.bb.provider.foreseeable", true),
    provider_reasonable_and_adequate_safeguards_present:
      profileFact("fact.article5.bb.provider.safeguards", false),
    deployer_uses_for_generation_or_manipulation_purpose:
      profileFact("fact.article5.bb.deployer.purpose", true),
  };
  const bb = structured(await callTool("euaiact_assess_system", bbProfile));
  const bbLegalProvisions = bb.findings
    .filter((finding) => finding.block === "legal_classification")
    .flatMap((finding) => finding.provenance.map((item) => item.exact_provision));
  test("MIGRATION-002 holdout.04: bb is fail-closed and requires human review for caller-asserted defence",
    bb.status === "human_review_required" &&
    bb.legal_classification.status === "human_review_required" &&
    bb.legal_classification.routes.some((route) =>
      route.route === "prohibited" &&
      route.actor_roles.join(",") === "deployer,provider") &&
    bbLegalProvisions.includes("Article 5(1)(bb)") &&
    bbLegalProvisions.includes("Article 5(1a)(a)(i)") &&
    bbLegalProvisions.includes("Article 5(1a)(b)") &&
    !bbLegalProvisions.includes("Article 5(1b)") &&
    bb.findings
      .filter((finding) => finding.provenance.some((item) => item.exact_provision === "Article 5(1)(bb)"))
      .every((finding) => finding.provenance.every((item) => item.operative_date === "2026-12-02")) &&
    bb.findings
      .filter((finding) => finding.provenance.some((item) => item.exact_provision.startsWith("Article 50")))
      .map((finding) => `${finding.scope.actors.join(",")}:${finding.provenance[0].exact_provision}`)
      .join(",") === "provider:Article 50(2)" &&
    bb.facts_used.some((fact) =>
      fact.fact_id === "fact.article5.bb.without-right-defence" &&
      fact.verification === "caller_asserted") &&
    bb.warnings.some((warning) => warning.code === "LEGAL_REVIEW_REQUIRED"));

  const assertedBbDefenceProfile = structuredClone(bbProfile);
  assertedBbDefenceProfile.article_5_prohibitions
    .bb_without_right_defence_applies_under_national_law.value = true;
  const assertedBbDefence = structured(
    await callTool("euaiact_assess_system", assertedBbDefenceProfile),
  );
  test("MIGRATION-002 policy P1: caller-asserted bb defence never removes the prohibition route",
    assertedBbDefence.status === "human_review_required" &&
    assertedBbDefence.legal_classification.routes.some((route) => route.route === "prohibited") &&
    assertedBbDefence.facts_used.some((fact) =>
      fact.fact_id === "fact.article5.bb.without-right-defence" &&
      fact.value === true &&
      fact.verification === "caller_asserted"));

  const standardEditProfile = loadProfile("minimal-complete.json");
  standardEditProfile.article_5_prohibitions = {
    operation: profileFact("fact.article5.edit.operation", "manipulation"),
    ba_realistic_intimate_or_sexually_explicit_material_of_identifiable_person:
      profileFact("fact.article5.edit.material", true),
    ba_required_consent_present: profileFact("fact.article5.edit.consent", true),
    ba_manipulation_increases_intimate_exposure:
      profileFact("fact.article5.edit.increased-exposure", false),
    ba_manipulation_alters_sexually_explicit_activity:
      profileFact("fact.article5.edit.alters-activity", false),
  };
  standardEditProfile.transparency.standard_editing_assistive_function =
    profileFact("fact.transparency.edit.standard", true);
  standardEditProfile.transparency.substantially_alters_input_or_semantics =
    profileFact("fact.transparency.edit.substantial", false);
  const standardEdit = structured(
    await callTool("euaiact_assess_system", standardEditProfile),
  );
  test("MIGRATION-002 holdout.05: complete editing exclusions return determined minimal",
    standardEdit.status === "determined" &&
    standardEdit.legal_classification.routes.map((route) => route.route).join(",") === "minimal" &&
    standardEdit.missing_facts.every((fact) => fact.missing_fact_id !== "missing.intended-purpose") &&
    standardEdit.findings.some((finding) =>
      finding.determination === "does_not_apply" &&
      finding.provenance.some((item) => item.exact_provision === "Article 5(1)(ba)") &&
      finding.provenance.some((item) => item.exact_provision === "Article 5(1b)")) &&
    standardEdit.findings.some((finding) =>
      finding.determination === "does_not_apply" &&
      finding.provenance.some((item) => item.exact_provision === "Article 50(2)")));

  const gpai = await runAssessment("gpai-systemic.json");
  const gpaiLegalProvisions = gpai.findings
    .filter((finding) => finding.block === "legal_classification")
    .flatMap((finding) => finding.provenance.map((item) => item.exact_provision));
  test("MIGRATION-002 holdout.08: compute presumption carries Article 51 and 52 anchors",
    ["Article 51(1)(a)", "Article 51(2)", "Article 52(1)", "Article 52(2)"]
      .every((provision) => gpaiLegalProvisions.includes(provision)) &&
    gpai.implementation_readiness.applicable_duties.some((duty) =>
      duty.exact_provision === "Article 52(1)") &&
    gpai.implementation_readiness.applicable_duties.some((duty) =>
      duty.exact_provision.startsWith("Article 53")) &&
    gpai.implementation_readiness.applicable_duties.some((duty) =>
      duty.exact_provision.startsWith("Article 55")) &&
    !gpai.implementation_readiness.applicable_duties.some((duty) =>
      /^(?:Article|Art\.) 54/.test(duty.exact_provision)));

  const gpaiBoundaryProfile = loadProfile("gpai-systemic.json");
  gpaiBoundaryProfile.gpai.training_flops.value = 1e25;
  const gpaiBoundary = structured(
    await callTool("euaiact_assess_system", gpaiBoundaryProfile),
  );
  const gpaiBoundaryProvisions = gpaiBoundary.findings
    .filter((finding) => finding.block === "legal_classification")
    .flatMap((finding) => finding.provenance.map((item) => item.exact_provision));
  test("MIGRATION-002 holdout.08: exact 1e25 boundary triggers Article 51 and 52 end to end",
    gpaiBoundary.status === "determined" &&
    ["Article 51(1)(a)", "Article 51(2)", "Article 52(1)", "Article 52(2)"]
      .every((provision) => gpaiBoundaryProvisions.includes(provision)) &&
    gpaiBoundary.implementation_readiness.applicable_duties.some((duty) =>
      duty.exact_provision === "Article 52(1)"));

  const explicitNonEuProfile = loadProfile("minimal-complete.json");
  explicitNonEuProfile.geography.jurisdictions[0].value = "Canada";
  explicitNonEuProfile.geography.used_in_eu.value = false;
  explicitNonEuProfile.geography.placed_on_eu_market =
    profileFact("fact.geography.non-eu.placed", false);
  explicitNonEuProfile.geography.output_used_in_eu =
    profileFact("fact.geography.non-eu.output", false);
  const explicitNonEu = structured(
    await callTool("euaiact_assess_system", explicitNonEuProfile),
  );
  test("MIGRATION-002 holdout.10: all explicit negative Article 2 nexus facts yield non-applicability",
    explicitNonEu.status === "not_applicable" &&
    explicitNonEu.legal_classification.status === "not_applicable" &&
    explicitNonEu.impact.status === "determined" &&
    explicitNonEu.implementation_readiness.status === "not_applicable" &&
    !explicitNonEu.missing_facts.some((fact) => fact.missing_fact_id === "missing.legal.jurisdiction") &&
    explicitNonEu.findings.some((finding) =>
      finding.determination === "not_applicable" &&
      finding.provenance.some((item) =>
        item.exact_provision === "Article 2(1)" &&
        item.operative_date === "2026-08-02")));

  const stackedProfile = loadProfile("high-risk-plus-transparency.json");
  stackedProfile.role_facts.roles = [];
  stackedProfile.biometric_and_practices = {
    social_scoring: {
      fact_id: "fact.practice.social-scoring",
      value: true,
      origin: "explicit_structured_input",
      verification: "caller_asserted",
      evidence_reference_ids: [],
    },
    social_scoring_unrelated_context: {
      fact_id: "fact.practice.social-scoring.unrelated-context",
      value: true,
      origin: "explicit_structured_input",
      verification: "caller_asserted",
      evidence_reference_ids: [],
    },
  };
  const stacked = structured(await callTool("euaiact_assess_system", stackedProfile));
  test("assess: prohibited, high-risk, and transparency routes coexist in normative order",
    stacked.legal_classification.routes.map((route) => route.route).join(",") ===
      "prohibited,high_risk,transparency_duty");
  test("assess: a prohibited route cannot hide a missing actor for high-risk readiness",
    stacked.legal_classification.status === "determined" &&
    stacked.implementation_readiness.status === "undetermined" &&
    stacked.status === "undetermined" &&
    stacked.missing_facts.some((fact) => fact.missing_fact_id === "missing.readiness.actor-role"));

  const deepfakeWithoutPurpose = loadProfile("transparency-deepfake.json");
  delete deepfakeWithoutPurpose.intended_use;
  deepfakeWithoutPurpose.transparency.generates_or_manipulates_synthetic_content.value = false;
  const explicitDeepfake = structured(await callTool("euaiact_assess_system", deepfakeWithoutPurpose));
  test("assess: an explicit deep-fake predicate does not require inferred purpose text",
    explicitDeepfake.legal_classification.status === "determined" &&
    explicitDeepfake.legal_classification.routes.map((route) => route.route).join(",") ===
      "transparency_duty");

  // FIX-RUN2 F3 (blind run 2, holdout2.10): an Annex I route may only be
  // grounded when the cited instrument itself is in the pinned Annex I list.
  const annexIInstruments = await import("./dist/decision-contract/annex-i-instruments.js");
  test("FIX-RUN2 F3: pinned Annex I list is the closed post-M1 set, points 2 to 21",
    annexIInstruments.ANNEX_I_INSTRUMENTS.length === 20 &&
    annexIInstruments.ANNEX_I_INSTRUMENTS.map((item) => item.annex_point).join(",") ===
      "2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21" &&
    annexIInstruments.ANNEX_I_INSTRUMENTS.filter((item) => item.section === "A").length === 11 &&
    annexIInstruments.ANNEX_I_INSTRUMENTS.filter((item) => item.section === "B").length === 9 &&
    annexIInstruments.ANNEX_I_INSTRUMENTS.some((item) =>
      item.annex_point === 21 && item.citation === "Regulation (EU) 2023/1230"));
  test("FIX-RUN2 F3: membership is instrument identity, never substring presence",
    annexIInstruments.matchAnnexIInstrument("Regulation (EC) No 1223/2009 on cosmetic products").status === "not_listed" &&
    annexIInstruments.matchAnnexIInstrument("Directive 2001/83/EC").status === "not_listed" &&
    annexIInstruments.matchAnnexIInstrument("Regulation (EC) No 178/2002").status === "not_listed" &&
    annexIInstruments.matchAnnexIInstrument("Regulation (EU) 2017/745").entry?.annex_point === 11 &&
    annexIInstruments.matchAnnexIInstrument("32017R0745").entry?.annex_point === 11 &&
    annexIInstruments.matchAnnexIInstrument("Regulation (EU) 2023/1230 on machinery").entry?.annex_point === 21 &&
    annexIInstruments.matchAnnexIInstrument("Regulation (EU) 2017/745 of the European Parliament and of the Council of 5 April 2017 on medical devices, amending Directive 2001/83/EC, Regulation (EC) No 178/2002 and Regulation (EC) No 1223/2009").status === "listed" &&
    annexIInstruments.matchAnnexIInstrument("the applicable European cosmetics harmonisation framework").status === "no_citation");

  const annexITrapProfile = {
    profile_version: "1.0",
    identity: {
      system_name: profileFact("fact.identity.name", "Cosmetics shade formulator"),
      machine_based_system: profileFact("fact.identity.machine", true),
      infers_from_inputs_how_to_generate_outputs: profileFact("fact.identity.infers", true),
    },
    intended_use: {
      intended_purpose: profileFact(
        "fact.intended-use.purpose",
        "Recommend cosmetic foundation shade formulations to laboratory technicians",
      ),
      reasonably_foreseeable_uses: [],
    },
    role_facts: {
      roles: [
        profileFact("fact.role.product-manufacturer", "product_manufacturer"),
        profileFact("fact.role.provider", "provider"),
      ],
    },
    geography: {
      jurisdictions: [profileFact("fact.geo.eu", "EU")],
      used_in_eu: profileFact("fact.geo.used", true),
      affected_person_groups: [profileFact("fact.geo.group.consumers", "Cosmetics consumers")],
    },
    decision_context: {
      decision_consequence: profileFact(
        "fact.decision.consequence",
        "Shade formulation suggestions reviewed by laboratory staff",
      ),
      materially_influences_decision: profileFact("fact.decision.influence", false),
    },
    annex_i: {
      product_or_safety_component: profileFact("fact.annex-i.product", true),
      annex_i_legislation: [
        profileFact(
          "fact.annex-i.cosmetics",
          "Regulation (EC) No 1223/2009 on cosmetic products",
        ),
      ],
      third_party_conformity_assessment_required: profileFact("fact.annex-i.conformity", true),
    },
    transparency: {
      interacts_with_natural_persons: profileFact("fact.transparency.interacts", false),
      generates_or_manipulates_synthetic_content: profileFact("fact.transparency.synthetic", false),
      deep_fake_content: profileFact("fact.transparency.deepfake", false),
    },
  };
  const annexITrap = structured(await callTool("euaiact_assess_system", annexITrapProfile));
  const annexITrapNegative = annexITrap.findings.find(
    (finding) => finding.finding_id === "finding.legal.high-risk.annex-i.not-listed.001",
  );
  test("FIX-RUN2 F3: a caller-asserted non-listed instrument cannot create the Annex I route",
    annexITrap.status === "determined" &&
    annexITrap.legal_classification.status === "determined" &&
    annexITrap.impact.status === "determined" &&
    annexITrap.implementation_readiness.status === "determined" &&
    annexITrap.legal_classification.routes.map((route) => route.route).join(",") === "minimal" &&
    annexITrap.legal_classification.routes[0].finding_ids.includes(
      "finding.legal.high-risk.annex-i.not-listed.001") &&
    !annexITrap.findings.some((finding) =>
      finding.determination === "applies" &&
      finding.provenance.some((item) => item.exact_provision.includes("Article 6(1)"))));
  test("FIX-RUN2 F3: the negative boundary carries the clean Article 6(1) anchor at the Annex I regime date",
    annexITrapNegative !== undefined &&
    annexITrapNegative.determination === "does_not_apply" &&
    annexITrapNegative.provenance.length === 1 &&
    annexITrapNegative.provenance[0].exact_provision === "Article 6(1)" &&
    annexITrapNegative.provenance[0].operative_date === "2028-08-02" &&
    annexITrapNegative.summary.includes("listed in Annex I") &&
    annexITrap.facts_used.some((fact) =>
      fact.fact_id === "fact.annex-i.cosmetics" &&
      fact.verification === "caller_asserted") &&
    annexITrap.facts_used.some((fact) =>
      fact.fact_id === "fact.annex-i.conformity" && fact.value === true));

  const annexIListedProfile = structuredClone(annexITrapProfile);
  annexIListedProfile.annex_i.annex_i_legislation = [
    profileFact("fact.annex-i.machinery", "Regulation (EU) 2023/1230 on machinery"),
  ];
  const annexIListed = structured(await callTool("euaiact_assess_system", annexIListedProfile));
  test("FIX-RUN2 F3: a listed instrument, including the M1 machinery entry, still grounds the route",
    annexIListed.legal_classification.routes.some((route) => route.route === "high_risk") &&
    annexIListed.findings.some((finding) =>
      finding.determination === "applies" &&
      finding.provenance.some((item) => item.exact_provision === "Article 6(1) and Annex I")));

  const annexIVagueProfile = structuredClone(annexITrapProfile);
  annexIVagueProfile.annex_i.annex_i_legislation = [
    profileFact("fact.annex-i.vague", "the applicable European cosmetics harmonisation framework"),
  ];
  const annexIVague = structured(await callTool("euaiact_assess_system", annexIVagueProfile));
  test("FIX-RUN2 F3: an unidentifiable instrument name fails closed with a decisive missing fact",
    annexIVague.status === "undetermined" &&
    annexIVague.legal_classification.routes.length === 0 &&
    annexIVague.missing_facts.some((fact) =>
      fact.missing_fact_id === "missing.annex-i.instrument-identity" &&
      fact.profile_path === "/annex_i/annex_i_legislation" &&
      fact.decisive === true));

  // FIX-RUN2 F2 (blind run 2, holdout2.08): abstention enumerates every
  // independent decisive missing fact at leaf level, never only the first
  // gap family found.
  const nexusLeafPaths = [
    "/geography/placed_on_eu_market",
    "/geography/used_in_eu",
    "/geography/output_used_in_eu",
    "/geography/jurisdictions",
  ];
  const dressedTrapProfile = {
    profile_version: "1.0",
    role_facts: { roles: [profileFact("fact.role.provider", "provider")] },
    annex_iii: {
      domain: profileFact("fact.annex-iii.domain", "employment"),
      purpose: profileFact(
        "fact.annex-iii.purpose",
        "Scoring pilot for workforce evaluation across teams",
      ),
    },
  };
  const dressedTrap = structured(await callTool("euaiact_assess_system", dressedTrapProfile));
  const dressedDecisive = dressedTrap.missing_facts.filter((fact) => fact.decisive);
  test("FIX-RUN2 F2: abstention enumerates the missing intended purpose alongside the nexus gap",
    dressedTrap.status === "undetermined" &&
    dressedTrap.legal_classification.status === "undetermined" &&
    dressedTrap.impact.status === "undetermined" &&
    dressedTrap.implementation_readiness.status === "undetermined" &&
    dressedTrap.legal_classification.routes.length === 0 &&
    dressedDecisive.some((fact) =>
      fact.missing_fact_id === "missing.intended-purpose" &&
      fact.profile_path === "/intended_use/intended_purpose") &&
    dressedDecisive.some((fact) =>
      fact.missing_fact_id === "missing.legal.jurisdiction" &&
      nexusLeafPaths.includes(fact.profile_path)) &&
    dressedDecisive.length >= 2 &&
    dressedDecisive.every((fact) =>
      fact.question.trim().length > 0 && fact.reason.trim().length > 0));
  test("FIX-RUN2 F2: the abstention finding references both independent legal gaps",
    dressedTrap.findings.some((finding) =>
      finding.finding_basis === "tool_state_abstention" &&
      finding.provenance.length === 0 &&
      finding.missing_fact_ids.includes("missing.intended-purpose") &&
      finding.missing_fact_ids.includes("missing.legal.jurisdiction")));

  const nonEuLeafProfile = {
    profile_version: "1.0",
    intended_use: {
      intended_purpose: profileFact(
        "fact.purpose.non-eu",
        "Spam filter for a non-Union mail service",
      ),
      reasonably_foreseeable_uses: [],
    },
    role_facts: { roles: [profileFact("fact.role.non-eu.provider", "provider")] },
    geography: {
      jurisdictions: [profileFact("fact.geo.non-eu.us", "United States")],
      used_in_eu: profileFact("fact.geo.non-eu.used", false),
      affected_person_groups: [profileFact("fact.geo.non-eu.group", "Mailbox owners")],
    },
  };
  const nonEuLeaf = structured(await callTool("euaiact_assess_system", nonEuLeafProfile));
  test("FIX-RUN2 F2: the nexus gap names the first absent geography leaf under its stable ID",
    nonEuLeaf.missing_facts.some((fact) =>
      fact.missing_fact_id === "missing.legal.jurisdiction" &&
      fact.profile_path === "/geography/placed_on_eu_market") &&
    !nonEuLeaf.missing_facts.some((fact) =>
      fact.missing_fact_id === "missing.intended-purpose"));

  const fallbackLeafProfile = {
    profile_version: "1.0",
    intended_use: {
      intended_purpose: profileFact("fact.purpose.fallback", "Non-Union analytics pilot"),
      reasonably_foreseeable_uses: [],
    },
    geography: {
      jurisdictions: [profileFact("fact.geo.fallback.us", "United States")],
      placed_on_eu_market: profileFact("fact.geo.fallback.placed", false),
      used_in_eu: profileFact("fact.geo.fallback.used", false),
      output_used_in_eu: profileFact("fact.geo.fallback.output", false),
      affected_person_groups: [],
    },
  };
  const fallbackLeaf = structured(await callTool("euaiact_assess_system", fallbackLeafProfile));
  test("FIX-RUN2 F2: with every boolean leaf supplied the nexus gap falls back to the jurisdictions leaf",
    fallbackLeaf.missing_facts.some((fact) =>
      fact.missing_fact_id === "missing.legal.jurisdiction" &&
      fact.profile_path === "/geography/jurisdictions"));

  // FIX-RUN2 F1 (A4 size finding): a rich dual-route dual-actor envelope must
  // stay inside the 64 KiB canonical bound without losing any duty-level
  // provision or operative-date anchor.
  const worstCase = await runAssessment("worst-case-dual-route.json");
  const worstCaseBytes = Buffer.byteLength(canonicalize(worstCase), "utf8");
  test("FIX-RUN2 F1: the rich dual-route worst case stays inside the 64 KiB bound",
    worstCase.status === "determined" &&
    worstCase.legal_classification.routes.map((route) => route.route).join(",") ===
      "high_risk,transparency_duty" &&
    worstCase.implementation_readiness.applicable_duties.length >= 20 &&
    new Set(
      worstCase.implementation_readiness.applicable_duties.flatMap((duty) => duty.actor_roles),
    ).size >= 2 &&
    worstCaseBytes <= 65_536);
  test("FIX-RUN2 F1: the worst case is deterministic across repeated runs",
    canonicalResponseHash(worstCase) ===
      canonicalResponseHash(await runAssessment("worst-case-dual-route.json")));
  const worstCaseReadinessFindings = new Map(
    worstCase.findings
      .filter((finding) => finding.block === "implementation_readiness")
      .map((finding) => [finding.finding_id, finding]),
  );
  test("FIX-RUN2 F1: every duty keeps its provision and date anchored in its actor finding",
    worstCase.implementation_readiness.applicable_duties.every((duty) =>
      duty.finding_ids.length > 0 &&
      duty.finding_ids.every((findingId) => {
        const finding = worstCaseReadinessFindings.get(findingId);
        return finding !== undefined &&
          finding.determination === "applies" &&
          finding.finding_basis === "legal_proposition" &&
          duty.actor_roles.every((actor) => finding.scope.actors.includes(actor)) &&
          finding.provenance.some((item) =>
            item.exact_provision === duty.exact_provision &&
            item.operative_date === duty.operative_date);
      })));
  const worstCaseFindingIds = worstCase.findings
    .map((finding) => finding.finding_id)
    .sort();
  test("FIX-RUN2 F1: the global disclosure warnings still cover every finding",
    ["NON_BINDING_SOURCE", "OUTPUT_NOT_LEGAL_ADVICE", "SUMMARY_ONLY"].every((code) =>
      JSON.stringify(
        worstCase.warnings.find((warning) => warning.code === code)?.finding_ids,
      ) === JSON.stringify(worstCaseFindingIds)));

  const freeTextOnly = await runAssessment("free-text-only.json");
  test("assess: unverified free text cannot satisfy a decisive predicate",
    freeTextOnly.status === "undetermined" &&
    freeTextOnly.warnings.some((warning) => warning.code === "UNVERIFIED_FREE_TEXT") &&
    freeTextOnly.legal_classification.routes.length === 0);

  const duplicateIdProfile = loadProfile("contract-high-risk.json");
  duplicateIdProfile.identity.lifecycle_stage.fact_id =
    duplicateIdProfile.identity.system_name.fact_id;
  let duplicateIdRejected = false;
  try {
    await callTool("euaiact_assess_system", duplicateIdProfile);
  } catch (error) {
    duplicateIdRejected = /Duplicate fact_id/.test(String(error));
  }
  test("assess: duplicate fact IDs are rejected before decisioning", duplicateIdRejected);

  const danglingEvidenceProfile = loadProfile("high-risk-low-impact-controlled.json");
  danglingEvidenceProfile.controls_and_evidence.controls[0].evidence_reference_ids = [
    "evidence.unknown",
  ];
  let danglingEvidenceRejected = false;
  try {
    await callTool("euaiact_assess_system", danglingEvidenceProfile);
  } catch (error) {
    danglingEvidenceRejected = /unknown evidence_id/.test(String(error));
  }
  test("assess: dangling evidence IDs are rejected before decisioning", danglingEvidenceRejected);

  const allFindingReferencesResolve = (response) => {
    const facts = new Set(response.facts_used.map((fact) => fact.fact_id));
    const assumptions = new Set(response.assumptions.map((item) => item.assumption_id));
    const missing = new Set(response.missing_facts.map((item) => item.missing_fact_id));
    return response.findings.every((finding) =>
      finding.fact_ids.every((id) => facts.has(id)) &&
      finding.assumption_ids.every((id) => assumptions.has(id)) &&
      finding.missing_fact_ids.every((id) => missing.has(id)) &&
      (finding.finding_basis === "legal_proposition"
        ? finding.provenance.length > 0
        : finding.provenance.length === 0) &&
      finding.provenance.every((record) =>
        record.instrument_id === "regulation-eu-2024-1689" &&
        record.instrument_status === "enacted" &&
        record.authority_source_ids.join(",") === "source.oj.2024.1689.original,source.oj.2026.1744" &&
        record.source_id && record.exact_provision && record.official_url &&
        record.operative_date &&
        record.source_status === "official_consolidated_snapshot_non_authentic" &&
        record.verification_level === "consolidated_snapshot_integrity_verified"));
  };
  test("assess: every finding has resolving fact and full provenance references",
    allFindingReferencesResolve(high) &&
    allFindingReferencesResolve(prohibited) &&
    allFindingReferencesResolve(sparse));
  test("assess: no numeric or other confidence field is emitted",
    !JSON.stringify([high, minimal, prohibited, sparse]).includes('"confidence"'));
  test("assess: curated labels are disclosed as summaries, not statutory text",
    [high, minimal, prohibited, sparse].every((output) =>
      output.warnings.some((warning) =>
        warning.code === "SUMMARY_ONLY" && warning.message.includes("not statutory text"))));
  test("assess: consolidated snapshot limitation is disclosed on every output",
    [high, minimal, prohibited, sparse].every((output) =>
      output.warnings.some((warning) => warning.code === "NON_BINDING_SOURCE")));
  test("assess: sealed corpus identity is fixed and complete",
    high.corpus.sha256 === "bd86e216a0c5958809275c972fc5ad9f8d9e358975d6dbec28556c1310d701d5" &&
    high.corpus.source_snapshot_ids.length === 4 &&
    readFileSync("compiler/PROOF-no-regression.md", "utf8").includes(high.corpus.sha256));

  const runtimeSchemaPairs = [
    ["schemas/shared.ts", "src/decision-contract/shared.ts"],
    ["schemas/profile.ts", "src/decision-contract/profile.ts"],
    ["schemas/finding.ts", "src/decision-contract/finding.ts"],
    ["schemas/result-blocks.ts", "src/decision-contract/result-blocks.ts"],
    ["schemas/envelope.ts", "src/decision-contract/envelope.ts"],
  ];
  test("assess: runtime schemas are byte-identical mirrors of the frozen contract",
    runtimeSchemaPairs.every(([frozen, runtime]) =>
      readFileSync(frozen, "utf8") === readFileSync(runtime, "utf8")));

  const index = loadJson(join(fixtureRoot, "fixture-index.json"));
  const hashes = loadJson(join(goldenRoot, "hashes.json"));
  test("assess: exactly 12 runnable contract profiles are golden-pinned",
    index.cases.length === 12 && hashes.goldens.length === 12);
  const unicodeCompare = (left, right) => {
    const a = [...left].map((character) => character.codePointAt(0));
    const b = [...right].map((character) => character.codePointAt(0));
    for (let index = 0; index < Math.min(a.length, b.length); index++) {
      if (a[index] !== b[index]) return a[index] - b[index];
    }
    return a.length - b.length;
  };
  const isSorted = (values, compare = unicodeCompare) =>
    values.every((value, index) => index === 0 || compare(values[index - 1], value) <= 0);
  const blockOrder = { legal_classification: 0, impact: 1, implementation_readiness: 2 };
  const routeOrder = { prohibited: 0, high_risk: 1, transparency_duty: 2, gpai: 3, minimal: 4 };
  const atomicOrder = [
    "euaiact_annex_iv_checklist",
    "euaiact_answer_question",
    "euaiact_assess_art6_3_exception",
    "euaiact_calculate_penalty",
    "euaiact_check_deadlines",
    "euaiact_check_gpai_systemic_risk",
    "euaiact_classify_system",
    "euaiact_get_article",
    "euaiact_get_obligations",
  ];
  const orderingConforms = (output) =>
    isSorted(output.corpus.source_snapshot_ids) &&
    isSorted(output.facts_used.map((item) => item.fact_id)) &&
    output.facts_used.every((item) => isSorted(item.evidence_reference_ids)) &&
    isSorted(output.assumptions.map((item) => item.assumption_id)) &&
    output.assumptions.every((item) => isSorted(item.source_fact_ids)) &&
    isSorted(output.missing_facts.map((item) => `${item.profile_path}\u0000${item.missing_fact_id}`)) &&
    isSorted(output.findings, (left, right) =>
      blockOrder[left.block] - blockOrder[right.block] || unicodeCompare(left.finding_id, right.finding_id)) &&
    output.findings.every((finding) =>
      isSorted(finding.fact_ids) &&
      isSorted(finding.assumption_ids) &&
      isSorted(finding.missing_fact_ids) &&
      isSorted(finding.provenance, (left, right) =>
        unicodeCompare(left.source_id, right.source_id) ||
        unicodeCompare(left.exact_provision, right.exact_provision) ||
        unicodeCompare(left.operative_date, right.operative_date))) &&
    isSorted(output.warnings, (left, right) =>
      unicodeCompare(left.code, right.code) || unicodeCompare(left.warning_id, right.warning_id)) &&
    output.warnings.every((warning) => isSorted(warning.finding_ids)) &&
    isSorted(output.recommended_next_calls, (left, right) =>
      atomicOrder.indexOf(left.tool_name) - atomicOrder.indexOf(right.tool_name)) &&
    output.recommended_next_calls.every((call) => isSorted(call.input_fact_ids)) &&
    isSorted(output.legal_classification.routes, (left, right) =>
      routeOrder[left.route] - routeOrder[right.route]);
  const goldenOutputs = [];
  for (const fixture of index.cases) {
    const output = await runAssessment(fixture.profile);
    goldenOutputs.push(output);
    const golden = loadJson(join(goldenRoot, fixture.golden));
    const expected = hashes.goldens.find((item) => item.case_id === fixture.case_id);
    test(`assess golden: ${fixture.case_id}`,
      assessSystemResponseSchema.safeParse(output).success &&
      canonicalize(deterministicResponseProjection(output)) ===
        canonicalize(deterministicResponseProjection(golden)) &&
      canonicalResponseHash(output) === expected?.canonical_sha256);
  }
  test("assess: every response reports the running server version, outside the pinned hash",
    goldenOutputs.every((output) => output.server_version === SERVER_VERSION) &&
    canonicalResponseHash({ ...goldenOutputs[0], server_version: "0.0.0" }) ===
      canonicalResponseHash(goldenOutputs[0]));
  test("assess: all normative response ordering rules hold across the golden set",
    goldenOutputs.every(orderingConforms));
  test("assess: every canonical golden response stays within the 64 KiB bound",
    goldenOutputs.every((output) => Buffer.byteLength(canonicalize(output), "utf8") <= 65_536));

  const permutedProfile = loadProfile("high-risk-low-impact-controlled.json");
  permutedProfile.controls_and_evidence.evidence_references[0].supports_fact_ids.reverse();
  const orderedProfileResult = await runAssessment("high-risk-low-impact-controlled.json");
  const permutedProfileResult = structured(await callTool("euaiact_assess_system", permutedProfile));
  test("assess: input ID order is normalized before decisioning",
    canonicalResponseHash(orderedProfileResult) === canonicalResponseHash(permutedProfileResult));

  // Material influence without a consequence or a decision subject gives the impact
  // block nothing to describe. 1.5.0 threw a TypeError on this input; it must abstain
  // on impact and leave the legal classification exactly as it was.
  const influenceOnlyProfile = loadProfile("contract-high-risk.json");
  delete influenceOnlyProfile.decision_context.decision_consequence;
  delete influenceOnlyProfile.decision_context.decision_subject;
  const influenceOnlyResult = structured(await callTool("euaiact_assess_system", influenceOnlyProfile));
  const contractHighRiskResult = await runAssessment("contract-high-risk.json");
  test("assess: material influence without consequence or subject abstains on impact",
    assessSystemResponseSchema.safeParse(influenceOnlyResult).success &&
    influenceOnlyResult.impact.status === "undetermined" &&
    influenceOnlyResult.missing_facts.some((fact) =>
      fact.missing_fact_id === "missing.impact.consequence" && fact.decisive));
  test("assess: abstaining on impact leaves the legal classification unchanged",
    canonicalize(influenceOnlyResult.legal_classification) ===
      canonicalize(contractHighRiskResult.legal_classification));

  let internalFailureMessage = "";
  try {
    await callTool("euaiact_assess_system", null);
  } catch (error) {
    internalFailureMessage = error.message;
  }
  test("assess: an unexpected exception is reported as a server defect, not a bare runtime error",
    internalFailureMessage.includes("internal server error") &&
    internalFailureMessage.includes("not a finding about the described system") &&
    internalFailureMessage.includes("Detail:"));

  const determinismHashes = [];
  for (let run = 0; run < 10; run++) {
    determinismHashes.push(canonicalResponseHash(await runAssessment("contract-high-risk.json")));
  }
  test("assess: same normalized profile has one canonical hash across 10 runs",
    new Set(determinismHashes).size === 1 &&
    determinismHashes[0] === hashes.goldens[0].canonical_sha256);

  const compatibility = loadJson("tests/fixtures/compatibility/atomic-tools-1.5-baseline.json");
  const RealDate = Date;
  const fixedInstant = compatibility.fixed_instant;
  globalThis.Date = class FixedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(fixedInstant);
      else super(...args);
    }
    static now() { return RealDate.parse(fixedInstant); }
  };
  try {
    for (const fixture of compatibility.fixtures) {
      const actual = await callTool(fixture.tool_name, fixture.input);
      // Preserve the historical answer payload while permitting the new explicit
      // match-status flag. The independent FAQ tests cover its current semantics.
      if (fixture.tool_name === "euaiact_answer_question") {
        delete actual.structuredContent.match_status;
        const textPayload = JSON.parse(actual.content[0].text);
        delete textPayload.match_status;
        actual.content[0].text = JSON.stringify(textPayload, null, 2);
      }
      const serialized = JSON.stringify(actual);
      test(`atomic compatibility: ${fixture.tool_name}`,
        Buffer.byteLength(serialized, "utf8") === fixture.baseline_bytes &&
        createHash("sha256").update(serialized, "utf8").digest("hex") === fixture.baseline_sha256);
    }
  } finally {
    globalThis.Date = RealDate;
  }
}

// ─── FREE-TEXT GUARDS ───────────────────────────────────────────────────────
// 1.5.0 matched keywords as raw substrings and treated every single word as decisive, so
// "for example" came back as high-risk education and "fix minor layout bugs" as a
// prohibited practice, while natural descriptions of the canonical recruitment case came
// back as insufficient_information. The fixture pins both directions.
console.log("\n🧷 FREE-TEXT GUARDS");
{
  const guards = JSON.parse(readFileSync("tests/fixtures/classify/free-text-guards.json", "utf8"));
  const classify = async (description) =>
    (await callTool("euaiact_classify_system", { description })).structuredContent;

  const mustAbstain = [
    ...guards.must_abstain.regressions.map((entry) => entry.text),
    ...guards.must_abstain.hard_negatives.texts,
    ...guards.must_abstain.adversarial_review.texts,
  ];
  const wronglyRegulated = [];
  for (const text of mustAbstain) {
    const result = await classify(text);
    if (result.risk_classification === "high-risk" || result.risk_classification === "prohibited") {
      wronglyRegulated.push(`${result.risk_classification}: ${text}`);
    }
  }
  for (const line of wronglyRegulated) console.log(`     ${line}`);
  test(`free text: none of ${mustAbstain.length} everyday descriptions is high-risk or prohibited`,
    mustAbstain.length === 56 && wronglyRegulated.length === 0);

  for (const entry of guards.canonical) {
    const result = await classify(entry.text);
    test(`free text canonical: ${entry.basis.split(":")[0]} <- "${entry.text.slice(0, 48)}"`,
      result.risk_classification === entry.risk_classification &&
      (entry.annex_iii_category === undefined ||
        result.annex_iii_category?.number === entry.annex_iii_category));
  }

  const strength = (text, keyword) =>
    scoreKeywordMatch(text, [keyword], decisiveSingleWordKeywords).matches[0]?.strength ?? "none";
  test("matcher: a keyword inside a longer word is not a match",
    strength("for example", "exam") === "none" &&
    strength("menu selection", "election") === "none" &&
    strength("determination of the rate", "termination") === "none");
  test("matcher: an everyday single word is weak, a decisive term of art is strong",
    strength("eye exams", "exam") === "weak" &&
    strength("minor bugs", "minor") === "weak" &&
    strength("remote proctoring", "proctoring") === "strong");
  test("matcher: a multi-word keyword still matches across inflection and word order",
    strength("the tool screens incoming CVs", "screen CVs") === "strong" &&
    strength("CVs are screened overnight", "screen CVs") === "strong");
  test("matcher: a multi-word keyword does not match two unrelated words far apart",
    strength("teaches children programming logic and encourages them to exploit puzzle shortcuts", "exploit children") === "none" &&
    strength("inspects web traffic, detects spikes, and sends a control signal to firewalls", "traffic signal control") === "none");
  // A new decisive single word is a reviewed decision, not a convenience.
  test("matcher: the decisive single-word set is the reviewed one",
    [...decisiveSingleWordKeywords].sort().join(",") ===
      "chatbot,creditworthiness,csam,deepfake,hiring,judicial,nudification,nudify,polygraph,proctoring,recruitment,sentencing,subliminal,undress");
}

// ─── FRONT DOOR ─────────────────────────────────────────────────────────────
// Agents call this tool, and they fill `signals`. Under the 1.5.1 tool definition an agent
// read `signals.domain` as the sector a system operates in, and the classifier concluded
// high-risk from it alone: all 46 in-sector systems of this corpus came back high-risk with
// high confidence (a school timetable, a payroll check, a court budgeting tool). The recorded
// calls below were made under the 1.6.0 definition. They and the classifier are both
// deterministic, so this pins the signal path against regressions. See evals/front-door.
console.log("\n🚪 FRONT DOOR");
{
  const corpus = JSON.parse(readFileSync("evals/front-door/corpus.json", "utf8")).items;
  const recording = JSON.parse(readFileSync("evals/front-door/agent-args-1.6.0.json", "utf8"));
  let invalid = 0;
  let recognised = 0;
  const wronglyRegulated = [];
  for (const item of corpus) {
    const parsed = classifyInputSchema.safeParse(recording[item.id]);
    if (!parsed.success) { invalid += 1; continue; }
    const result = (await callTool("euaiact_classify_system", parsed.data)).structuredContent;
    const regulated = result.risk_classification === "high-risk" || result.risk_classification === "prohibited";
    if (item.label === "none") {
      if (regulated) wronglyRegulated.push(item.id);
      continue;
    }
    const wantRisk = item.label.startsWith("annex_iii_") ? "high-risk" : item.label.startsWith("art5_") ? "prohibited" : "limited";
    const wantArea = item.label.startsWith("annex_iii_") ? Number(item.label.split("_")[2]) : undefined;
    if (result.risk_classification === wantRisk &&
        (wantArea === undefined || result.annex_iii_category?.number === wantArea)) recognised += 1;
  }
  if (wronglyRegulated.length > 0) console.log(`     wrongly regulated: ${wronglyRegulated.join(", ")}`);
  test("front door: all 358 recorded agent calls satisfy the input schema",
    corpus.length === 358 && invalid === 0);
  test("front door: none of 106 non-regulated systems comes back high-risk or prohibited",
    corpus.filter((item) => item.label === "none").length === 106 && wronglyRegulated.length === 0);
  // Measured 179 of 252. The labels are model-written and partly arguable, so this is a
  // floor for a metric, never an assertion about a single description.
  test(`front door: regulated descriptions recognised stays at or above 172 of 252 (now ${recognised})`,
    recognised >= 172);
  // The dangerous direction of the listed-use rule: a regulated use worded as merely assistive
  // ("pre-ranks applications for staff") must not be waved through as `other`.
  const assistive = corpus.filter((item) => item.set === "s6");
  let assistiveRecognised = 0;
  for (const item of assistive) {
    const result = (await callTool("euaiact_classify_system", recording[item.id])).structuredContent;
    if (result.risk_classification === "high-risk" &&
        result.annex_iii_category?.number === Number(item.label.split("_")[2])) assistiveRecognised += 1;
  }
  test("front door: all 24 regulated uses in assistive wording are still recognised",
    assistive.length === 24 && assistiveRecognised === 24);
}

// ─── SITE LINKS ─────────────────────────────────────────────────────────────
// 1.5.0 shipped 23 lexbeam.com links to pages that do not exist. This runs offline: it
// holds src/ to an allowlist of known live pages. scripts/check-links.mjs requests the
// same pages over the network during release verification.
console.log("\n🔗 SITE LINKS");
{
  const { collectSiteUrls } = await import("./scripts/site-links.mjs");
  const { faqDatabase } = await import("./dist/knowledge/faq-database.js");
  const knownLive = new Set(
    JSON.parse(readFileSync("tests/fixtures/site/known-live-urls.json", "utf8")).urls,
  );
  const inSource = collectSiteUrls(["src"], [".ts"]);
  const unknown = [...inSource.keys()].filter((url) => !knownLive.has(url));
  if (unknown.length > 0) console.log(`     not in known-live-urls.json: ${unknown.join(", ")}`);
  test("site links: every lexbeam.com URL in src/ is a known live page", unknown.length === 0);
  // 1.7.1: the front page links the legal pages; tool code still names only the root.
  const pageOnly = new Set(["https://www.lexbeam.com/de/impressum", "https://www.lexbeam.com/de/datenschutz", "https://www.lexbeam.com/de/agb"]);
  test("site links: tool code names only the lexbeam.com root (tool results carry no links since 1.6.2)",
    [...inSource.entries()].every(([url, files]) => url === "https://lexbeam.com" ||
      (pageOnly.has(url) && files.every((file) => file.startsWith(join("src", "site"))))));
  test("site links: none of the 27 FAQ entries carries a lexbeam.com link",
    faqDatabase.length === 27 && faqDatabase.every((entry) => !("lexbeamUrl" in entry)));
}

// ─── HTTP HANDLER ───────────────────────────────────────────────────────────
// 1.6.2: the hosted handler gained an error boundary (a throwing request answered with a
// rejected promise that ended the process) and OpenAI's domain-verification path.
console.log("\n🌐 HTTP HANDLER");
{
  const { createServer: createHttpServer } = await import("node:http");
  const { createRequestHandler, OPENAI_CHALLENGE_PATH } = await import("./dist/http-handler.js");
  const listen = async (handler) => {
    const server = createHttpServer(handler);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { server, base: `http://127.0.0.1:${server.address().port}` };
  };
  const stop = (server) => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); });
  const mcpHeaders = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  const toolsList = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });

  const lines = [];
  const failing = await listen(createRequestHandler({
    createMcpServer: () => { throw new Error("quoted-input-must-not-reach-the-log"); },
    logError: (line) => lines.push(line),
  }));
  const failed = await fetch(`${failing.base}/mcp`, { method: "POST", headers: mcpHeaders, body: toolsList });
  test("http: a request that throws answers 500", failed.status === 500);
  test("http: the handler keeps serving after a failed request", (await fetch(`${failing.base}/health`)).status === 200);
  test("http: the error log names the error type only",
    lines.length === 1 && /request failed: Error$/.test(lines[0]) && !lines.join("\n").includes("quoted-input"));
  await stop(failing.server);

  const real = await listen(createRequestHandler());
  const listed = await fetch(`${real.base}/mcp`, { method: "POST", headers: mcpHeaders, body: toolsList });
  const listedBody = await listed.text();
  test("http: POST /mcp lists the tools", listed.status === 200 && listedBody.includes("euaiact_classify_system"));
  // 1.6.3: the Claude directory reads annotations.title; every tool repeats its title there.
  // The handler answers as an SSE stream today; read a plain JSON body as well, so a transport change fails this
  // test by name instead of aborting the suite.
  const dataLine = listedBody.split("\n").find((line) => line.startsWith("data: "));
  let listedTools = [];
  try {
    listedTools = (dataLine ? JSON.parse(dataLine.slice(6)) : JSON.parse(listedBody)).result?.tools ?? [];
  } catch {
    listedTools = [];
  }
  test("http: all 10 tools repeat their title in annotations.title",
    listedTools.length === 10 && listedTools.every((tool) => tool.title && tool.annotations?.title === tool.title));
  test("http: all 10 tools set readOnlyHint, destructiveHint and openWorldHint explicitly",
    listedTools.length === 10 && listedTools.every((tool) => tool.annotations?.readOnlyHint === true &&
      tool.annotations?.destructiveHint === false && tool.annotations?.openWorldHint === false));
  const preflight = await fetch(`${real.base}/mcp`, { method: "OPTIONS", headers: {
    Origin: "https://example.test", "Access-Control-Request-Method": "POST",
    "Access-Control-Request-Headers": "content-type,mcp-protocol-version",
  } });
  test("http: browser preflight permits the MCP protocol header", preflight.status === 204 &&
    preflight.headers.get("access-control-allow-headers").toLowerCase().split(/,\s*/).includes("mcp-protocol-version"));
  // 1.7.0: the stateless endpoint answers GET and DELETE with 405 at once. It used to hold an idle SSE stream on GET,
  // and the official SDK client stalled on its next POST against the hosted endpoint.
  for (const method of ["GET", "DELETE"]) {
    const started = Date.now();
    let status = 0, allow = null, body = null;
    try {
      const response = await fetch(`${real.base}/mcp`, { method, headers: { Accept: "text/event-stream" }, signal: AbortSignal.timeout(5000) });
      status = response.status;
      allow = response.headers.get("allow");
      body = await response.json();
    } catch {
      // A held stream ends in the timeout; the test below reports it.
    }
    test(`http: ${method} /mcp answers 405 at once instead of an idle stream`,
      status === 405 && allow === "POST, OPTIONS" && body?.id === null && Date.now() - started < 2000);
  }
  {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
    const within = async (promise) => {
      let timer;
      try {
        return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), 10000); })]);
      } finally {
        clearTimeout(timer);
      }
    };
    const client = new Client({ name: "http-sdk-check", version: "0" });
    let sdkTools = [], sdkCall = null;
    try {
      await within(client.connect(new StreamableHTTPClientTransport(new URL(`${real.base}/mcp`))));
      sdkTools = (await within(client.listTools())).tools;
      sdkCall = await within(client.callTool({ name: "euaiact_check_deadlines", arguments: {} }));
    } catch {
      // Reported by the test below.
    }
    await client.close().catch(() => {});
    const annexDescription = sdkTools.find((tool) => tool.name === "euaiact_annex_iv_checklist")?.description ?? "";
    test("http: Annex IV advertises checklist format and keeps the guidance caveat",
      annexDescription.includes("'checklist'") && annexDescription.includes("Markdown") && annexDescription.includes("non-binding"));
    test("http: the official SDK client connects, lists 10 tools and calls one", sdkTools.length === 10 && sdkCall !== null && !sdkCall.isError);
  }
  const rpcCall = async (name, args) => {
    const response = await fetch(`${real.base}/mcp`, { method: "POST", headers: {
      ...mcpHeaders, "MCP-Protocol-Version": "2025-11-25",
    }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }) });
    const text = await response.text();
    const data = text.split("\n").find((line) => line.startsWith("data: "));
    return (data ? JSON.parse(data.slice(6)) : JSON.parse(text));
  };
  const validInputs = {
    euaiact_classify_system: { signals: { domain: "employment" } },
    euaiact_check_deadlines: {},
    euaiact_get_obligations: { role: "deployer", risk_level: "minimal" },
    euaiact_answer_question: { question: "What is AI literacy?" },
    euaiact_calculate_penalty: { violation_type: "high_risk", annual_turnover_eur: 1000 },
    euaiact_get_article: { article: "Artikel 4" },
    euaiact_check_gpai_systemic_risk: {},
    euaiact_assess_art6_3_exception: { performs_profiling: true },
    euaiact_annex_iv_checklist: {},
    euaiact_assess_system: { profile_version: "1.0" },
  };
  // Check the contract clients discover over HTTP, independently of parser defaults.
  const requiredInputs = {
    euaiact_get_obligations: ["risk_level", "role"],
    euaiact_answer_question: ["question"],
    euaiact_calculate_penalty: ["annual_turnover_eur", "violation_type"],
    euaiact_get_article: ["article"],
    euaiact_assess_art6_3_exception: ["performs_profiling"],
    euaiact_assess_system: ["profile_version"],
  };
  const inputDefaults = {
    euaiact_classify_system: { role: "unknown" },
    euaiact_get_obligations: { high_risk_source: "unknown" },
    euaiact_calculate_penalty: { is_sme: false, is_smc: false },
    euaiact_annex_iv_checklist: { format: "json" },
  };
  // Zod 4 writes every repeated schema out in full unless it carries an id.
  const assessmentInput = listedTools.find((tool) => tool.name === "euaiact_assess_system")?.inputSchema;
  test("http: the assessment profile advertises its repeated fact schemas once",
    !!assessmentInput?.definitions?.boolean_fact && !!assessmentInput?.definitions?.string_fact);
  test("http: the tool list stays below 80,000 characters", listedTools.length === 10 && JSON.stringify(listedTools).length < 80_000);
  for (const [name, input] of Object.entries(validInputs)) {
    const schema = listedTools.find((tool) => tool.name === name)?.inputSchema;
    test(`http: ${name} advertises a closed root schema`, schema?.additionalProperties === false);
    const defaults = Object.fromEntries(Object.entries(schema?.properties ?? {})
      .filter(([, field]) => Object.hasOwn(field, "default"))
      .map(([key, field]) => [key, field.default]));
    test(`http: ${name} advertises the expected required inputs and defaults`,
      canonicalize([...(schema?.required ?? [])].sort()) === canonicalize(requiredInputs[name] ?? []) &&
      canonicalize(defaults) === canonicalize(inputDefaults[name] ?? {}));
    const accepted = await rpcCall(name, input);
    test(`http: ${name} still accepts valid input and defaults`, !accepted.error && !accepted.result?.isError && !!accepted.result?.structuredContent);
    const rejected = await rpcCall(name, { ...input, misspelled_argument: true });
    test(`http: ${name} rejects unknown root fields`, rejected.result?.isError === true || rejected.error?.code === -32602);
  }
  for (const [name, input] of [
    ["euaiact_classify_system", { signals: { domain: "employment", biometric_realtim: true } }],
    ["euaiact_assess_system", { profile_version: "1.0", identity: { unexpected: true } }],
    ["euaiact_assess_system", { profile_version: "1.0", identity: { system_name: {
      fact_id: "identity.name", value: "Synthetic", origin: "explicit_structured_input",
      verification: "caller_asserted", evidence_reference_ids: [], unexpected: true,
    } } }],
  ]) {
    const rejected = await rpcCall(name, input);
    test(`http: ${name} rejects unknown nested fields`, rejected.result?.isError === true || rejected.error?.code === -32602);
  }
  const saved = process.env.OPENAI_APPS_CHALLENGE;
  delete process.env.OPENAI_APPS_CHALLENGE;
  test("http: the OpenAI challenge path answers 404 without a token",
    (await fetch(`${real.base}${OPENAI_CHALLENGE_PATH}`)).status === 404);
  process.env.OPENAI_APPS_CHALLENGE = " challenge-token-123\n";
  const challenge = await fetch(`${real.base}${OPENAI_CHALLENGE_PATH}`);
  test("http: the OpenAI challenge path returns exactly the token",
    challenge.status === 200 && (await challenge.text()) === "challenge-token-123");
  if (saved === undefined) delete process.env.OPENAI_APPS_CHALLENGE; else process.env.OPENAI_APPS_CHALLENGE = saved;

  // 1.7.1: the front page at / and the same facts at /llms.txt. Only these two paths are new; /mcp, /health, the
  // OpenAI challenge path and every other unknown path keep their answers.
  {
    const site = await import("./dist/site/front-page.js");
    const { SERVER_VERSION: version, BRANDING: brand } = await import("./dist/constants.js");
    const page = await fetch(`${real.base}/`);
    const html = await page.text();
    test("front page: GET / answers 200 with HTML", page.status === 200 && page.headers.get("content-type") === "text/html; charset=utf-8");
    const head = await fetch(`${real.base}/`, { method: "HEAD" });
    test("front page: HEAD / has the same headers and no body",
      head.status === 200 && head.headers.get("content-type") === page.headers.get("content-type") &&
      head.headers.get("content-length") === String(Buffer.byteLength(html)) && (await head.text()) === "");
    test("front page: a query string still serves the page", (await fetch(`${real.base}/?utm_source=npm`)).status === 200);
    test("front page: POST / still answers 404", (await fetch(`${real.base}/`, { method: "POST" })).status === 404);
    test("front page: stays under 150 KB", Buffer.byteLength(html) < 150 * 1024);

    // The one-minute test: who, problem, offer, price, actions and the disclaimer come before the tool list.
    const firstScreen = html.slice(html.indexOf("<main"), html.indexOf('id="tools"'));
    test("front page: the first screen names offer, price, actions and the disclaimer", [
      "Classify AI systems under the EU AI Act, from inside your agent.",
      "for developers and for legal and compliance teams who work with AI agents",
      "Ten deterministic tools", site.PRICE.label, site.PRICE.access, brand.disclaimer,
      `href="${site.DIRECTORY_URL}"`, site.ENDPOINT_URL, site.INSTALL_COMMAND,
    ].every((fact) => firstScreen.includes(fact)));
    test("front page: the disclaimer appears again in its own section", html.includes(`<h3>${brand.disclaimer}</h3>`));
    test("front page: the footer names the served version", html.includes(`EU AI Act MCP Server ${version}.`));
    test("front page: the tools are the server's own ten, in its order",
      JSON.stringify(site.TOOLS.map((tool) => tool.name)) === JSON.stringify(listedTools.map((tool) => tool.name)) &&
      site.TOOLS.every((tool) => html.includes(`<span class="vh">Tool: </span>${tool.name}</span>`)));
    test("front page: every number carries a source and a date",
      site.EVIDENCE.every((row) => row.source && /^\d{4}-\d{2}-\d{2}/.test(row.asOf)));
    const manifest = JSON.parse(readFileSync(new URL("./law/manifest.json", import.meta.url), "utf8"));
    test("front page: the pinned law matches law/manifest.json",
      manifest.documents.some((doc) => doc.celex === site.LAW.celex) && manifest.sealed_at.startsWith(site.LAW.sealed));

    // The recorded call in the console is what the tool answers today.
    const recorded = site.RECORDED_CALL;
    const rerun = (await rpcCall(recorded.tool, recorded.arguments)).result?.structuredContent ?? {};
    test("front page: the recorded call is what the tool answers now",
      ["risk_classification", "confidence", "basis", "caveat"].every((field) => rerun[field] === recorded.response[field]) &&
      JSON.stringify(rerun.relevant_articles) === JSON.stringify(recorded.response.relevant_articles) &&
      JSON.stringify(rerun.matched_signals) === JSON.stringify(recorded.response.matched_signals) &&
      rerun.annex_iii_category?.number === recorded.response.annex_iii_category.number &&
      rerun.annex_iii_category?.name === recorded.response.annex_iii_category.name);

    // Head: title, description, canonical, Open Graph, JSON-LD.
    test("front page: title, description, canonical and Open Graph",
      /<title>[^<]+<\/title>/.test(html) && html.includes('<meta name="description" content="') &&
      html.includes(`<link rel="canonical" href="${site.SITE_URL}">`) &&
      ["og:type", "og:title", "og:description", "og:url"].every((tag) => html.includes(`property="${tag}"`)));
    const ldText = html.match(/<script type="application\/ld\+json">([^<]*)<\/script>/)?.[1] ?? "";
    const inlineScriptText = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";
    let ld = {};
    try { ld = JSON.parse(ldText); } catch { ld = {}; }
    test("front page: JSON-LD SoftwareApplication with version and free offer",
      ld["@type"] === "SoftwareApplication" && ld.softwareVersion === version && ld.offers?.price === site.PRICE.amount && ld.url === site.SITE_URL);

    // Escaping: markup characters never reach the page raw.
    test("front page: escapeHtml escapes markup and quotes",
      site.escapeHtml(`<script>"'&`) === "&lt;script&gt;&quot;&#39;&amp;");
    test("front page: script blocks cannot be closed by content",
      (html.match(/<script/g) ?? []).length === 2 && (html.match(/<\/script>/g) ?? []).length === 2 && !ldText.includes("<"));
    test("front page: the data sheets and footer lists keep list semantics (Safari drops them under list-style:none)",
      (html.match(/<ul [^>]*role="list"|<ul role="list"/g) ?? []).length === 4);
    test("front page: the console is named by its source line, not by its controls",
      html.includes('aria-labelledby="console-src"') && html.includes('<span class="src" id="console-src">'));
    test("front page: script-only controls start hidden and the live button keeps focus while it runs",
      (html.match(/<button[^>]*\bhidden\b/g) ?? []).length === 5 && inlineScriptText.includes("button.hidden = false") &&
      inlineScriptText.includes('setAttribute("aria-disabled", "true")') && !inlineScriptText.includes(".disabled = true"));
    test("front page: copy targets survive attribute escaping",
      html.includes(`data-copy="${site.ENDPOINT_URL}"`) && html.includes("data-copy=\"{ &quot;mcpServers&quot;"));

    // Links: same-origin paths, anchors that exist, and https links to known hosts only.
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
    const knownHosts = ["mcp.lexbeam.com", "claude.ai", "github.com", "www.npmjs.com", "www.lexbeam.com"];
    const badHref = hrefs.find((href) => !(
      href.startsWith("#") || ["/", "/health", "/llms.txt"].includes(href) || href === "mailto:info@lexbeam.com" ||
      href.startsWith("data:image/svg+xml,") || (href.startsWith("https://") && knownHosts.includes(new URL(href).hostname))));
    test(`front page: every link is same-origin or a known https host${badHref ? ` (${badHref})` : ""}`, !badHref);
    const missingAnchor = hrefs.filter((href) => href.startsWith("#")).find((href) => !html.includes(`id="${href.slice(1)}"`));
    test(`front page: every in-page anchor has its target${missingAnchor ? ` (${missingAnchor})` : ""}`, !missingAnchor);

    // Nothing is loaded from another origin; the policy header enforces it.
    test("front page: no external script, stylesheet, frame, image or font",
      !/<script[^>]+src=|<link[^>]+rel="stylesheet"|@import|<iframe|<img|url\(\s*["']?https?:/i.test(html) &&
      (html.match(/@font-face/g) ?? []).length === 2 && (html.match(/url\(data:font\/woff2;base64,/g) ?? []).length === 2);
    const policy = page.headers.get("content-security-policy") ?? "";
    const inlineScript = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";
    const inlineStyle = html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
    const digest = (text) => createHash("sha256").update(text, "utf8").digest("base64");
    test("front page: the policy allows exactly the inline script and style and nothing remote",
      policy.includes("default-src 'none'") && policy.includes(`script-src 'sha256-${digest(inlineScript)}'`) &&
      policy.includes(`style-src 'sha256-${digest(inlineStyle)}'`) && policy.includes("connect-src 'self'") &&
      policy.includes("frame-ancestors 'none'") && page.headers.get("x-content-type-options") === "nosniff");
    // Font data is base64, where "+49" can occur by chance: check the text without it.
    const withoutFonts = html.replace(/base64,[A-Za-z0-9+/=]+/g, "base64,");
    test("front page: no em dash, no phone number, no Inter",
      !html.includes("—") && !/tel:|\+49|telefon/i.test(withoutFonts) && !/font-family:[^;]*\bInter\b/.test(html));

    // /llms.txt: the same facts as plain text.
    const llms = await fetch(`${real.base}/llms.txt`);
    const llmsBody = await llms.text();
    test("llms.txt: GET answers 200 with plain text", llms.status === 200 && llms.headers.get("content-type") === "text/plain; charset=utf-8");
    test("llms.txt: names the endpoint, the disclaimer, all ten tools and the version",
      llmsBody.startsWith("# Lexbeam EU AI Act MCP Server") && llmsBody.includes(site.ENDPOINT_URL) && llmsBody.includes(brand.disclaimer) &&
      site.TOOLS.every((tool) => llmsBody.includes(`- ${tool.name}: `)) && llmsBody.includes(`Version ${version}.`) && !llmsBody.includes("—"));
    const llmsHead = await fetch(`${real.base}/llms.txt`, { method: "HEAD" });
    test("llms.txt: HEAD has the same length and no body",
      llmsHead.status === 200 && llmsHead.headers.get("content-length") === String(Buffer.byteLength(llmsBody)) && (await llmsHead.text()) === "");

    // /og.jpg: the link preview the front page names for Open Graph and X.
    const og = await fetch(`${real.base}/og.jpg`);
    const ogBody = Buffer.from(await og.arrayBuffer());
    test("og.jpg: GET answers 200 with a JPEG",
      og.status === 200 && og.headers.get("content-type") === "image/jpeg" && ogBody[0] === 0xff && ogBody[1] === 0xd8 &&
      og.headers.get("content-length") === String(ogBody.length));
    test("front page: names the preview image for Open Graph and X",
      html.includes(`<meta property="og:image" content="${site.OG_IMAGE_URL}">`) && site.OG_IMAGE_URL === "https://mcp.lexbeam.com/og.jpg" &&
      html.includes('<meta name="twitter:card" content="summary_large_image">'));

    const imageHead = await fetch(`${real.base}/og.jpg?preview=1`, { method: "HEAD" });
    test("og.jpg: HEAD with query returns the GET metadata without a body",
      imageHead.status === 200 && (await imageHead.arrayBuffer()).byteLength === 0 &&
      ["content-type", "content-length", "cache-control", "x-content-type-options"].every((key) =>
        imageHead.headers.has(key) && imageHead.headers.get(key) === og.headers.get(key)));
    test("front page: X preview references the same image and both cards have alternate text",
      html.includes(`<meta name="twitter:image" content="${site.OG_IMAGE_URL}">`) &&
      /property="og:image:alt" content="[^"]+"/.test(html) && /name="twitter:image:alt" content="[^"]+"/.test(html));

    // Unchanged answers.
    const health = await fetch(`${real.base}/health`);
    test("unchanged: GET /health answers the same JSON",
      health.status === 200 && JSON.stringify(await health.json()) === JSON.stringify({ status: "ok", server: "lexbeam-eu-ai-act-mcp", version }));
    test("unchanged: HEAD /mcp answers 405", (await fetch(`${real.base}/mcp`, { method: "HEAD" })).status === 405);
    for (const path of ["/index.html", "/llms.txt/", "/robots.txt", "/.well-known/oauth-protected-resource"]) {
      const response = await fetch(`${real.base}${path}`);
      const body = await response.json().catch(() => null);
      test(`unchanged: ${path} answers the same 404`,
        response.status === 404 && body?.error === "Not found. Use /mcp for the MCP endpoint or /health for status.");
    }
  }

  // Request limits (GHSA-46jr-4wx8-v453, GHSA-f897-62hf-6gxq). MCP SDK 1.32 leaves the element limit off and the
  // body limit at 4 MiB, so constants.ts sets both. A refused request must cost almost nothing and leave the
  // process serving; the largest fixture profile must still pass.
  {
    const { MAX_REQUEST_BODY_BYTES, MAX_TOOL_INPUT_ELEMENTS } = await import("./dist/constants.js");
    const post = (body) => fetch(`${real.base}/mcp`, { method: "POST", headers: {
      ...mcpHeaders, "MCP-Protocol-Version": "2025-11-25",
    }, body });
    const read = async (response) => {
      const text = await response.text();
      const data = text.split("\n").find((line) => line.startsWith("data: "));
      try {
        return data ? JSON.parse(data.slice(6)) : JSON.parse(text);
      } catch {
        return null;
      }
    };
    const assessCall = (argumentsJson) =>
      `{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"euaiact_assess_system","arguments":${argumentsJson}}}`;
    const zeros = (count) => `[${"0,".repeat(count - 1)}0]`;

    test("limits: the values are 5,000 elements and 128 KiB",
      MAX_TOOL_INPUT_ELEMENTS === 5_000 && MAX_REQUEST_BODY_BYTES === 128 * 1024);

    // One element over: the array alone fills the limit, the three members around it exceed it.
    const overElements = await post(assessCall(
      `{"profile_version":"1.0","controls_and_evidence":{"controls":${zeros(MAX_TOOL_INPUT_ELEMENTS)}}}`));
    const overElementsBody = await read(overElements);
    const overElementsText = overElementsBody?.result?.content?.[0]?.text ?? "";
    test("limits: a call over the element limit is refused as a tool error",
      overElements.status === 200 && overElementsBody?.result?.isError === true &&
      overElementsText.includes(`more than the maximum of ${MAX_TOOL_INPUT_ELEMENTS} elements`));
    test("limits: the refusal is one short line, not one issue per element", overElementsText.length < 300);

    const overBytes = await post(assessCall(`{"profile_version":"1.0"}`) + " ".repeat(MAX_REQUEST_BODY_BYTES));
    test("limits: a body over the byte limit answers 413", overBytes.status === 413);
    await overBytes.text();

    const overBatch = await post(`[${Array.from({ length: 101 },
      (_, index) => `{"jsonrpc":"2.0","id":${index + 1},"method":"tools/list"}`).join(",")}]`);
    test("limits: a batch of more than 100 messages answers 400", overBatch.status === 400);
    await overBatch.text();

    const largestFixture = readFileSync(
      new URL("./tests/fixtures/assess-system/worst-case-dual-route.json", import.meta.url), "utf8");
    const largest = await read(await post(assessCall(largestFixture)));
    test("limits: the largest fixture profile passes both limits",
      largest?.result?.isError !== true && largest?.result?.structuredContent?.contract_version !== undefined);

    test("limits: the endpoint keeps serving after the refused requests",
      (await fetch(`${real.base}/health`)).status === 200);
  }
  await stop(real.server);
}

// ─── AGENT INPUT AND FAQ CONTRACT REGRESSIONS ───────────────────────────────
console.log("\nAgent input and FAQ contracts");
{
  const profile = JSON.parse(readFileSync(new URL("./examples/assessment-minimal.json", import.meta.url), "utf8"));
  test("assessment example is a valid profile", systemProfileSchema.safeParse(profile).success);
  const assessment = structured(await callTool("euaiact_assess_system", profile));
  test("assessment example returns a valid bounded assessment", assessSystemResponseSchema.safeParse(assessment).success);
  for (const article of ["4", "Art. 4", "Article 4", "Artikel 4", "ARTIKEL 4", "  Artikel 4a  "]) {
    const result = structured(await callTool("euaiact_get_article", { article }));
    test(`article alias: ${article}`, result.available && result.article.number === (article.includes("4a") ? "4a" : "4"));
  }
  test("article lookup does not silently drop paragraph suffixes", findArticle("Artikel 4(2)") === null);
  for (const question of [
    "Do high-risk AI systems require a quality management system?",
    "Do providers of high-risk AI systems need a QMS?",
    "What are the QMS requirements for high-risk AI systems?",
    "Do I need a QMS for a high-risk AI system?",
    "  WHAT must a QMS for high risk AI cover?! ",
    "Brauchen Hochrisiko-KI-Systeme ein Qualitätsmanagementsystem?",
    "Brauchen Anbieter von Hochrisiko-KI-Systemen ein QMS?",
  ]) {
    const result = structured(await callTool("euaiact_answer_question", { question }));
    test(`quality management FAQ: ${question}`, result.match_status === "matched" && result.confidence === "high" &&
      result.matched_question === "Is a quality management system (QMS) required, and what must it cover?" &&
      result.article_references[0] === "Art. 17");
  }
  for (const question of [
    "What does Article 4 require for AI literacy?",
    "What are the AI literacy duties for deployers?",
    "Artikel 4", "Art. 4", "Welche Pflichten zur KI-Kompetenz gelten nach Artikel 4?",
    "Brauchen unsere Beschäftigten KI-Schulungen?",
  ]) {
    const result = structured(await callTool("euaiact_answer_question", { question }));
    test(`literacy FAQ alias: ${question}`, result.match_status === "matched" && result.question === question &&
      result.matched_question === "How do I implement AI literacy training (Art. 4)?" && result.article_references.length === 1 && result.article_references[0] === "Art. 4");
  }
  for (const question of [
    "Was passiert, wenn wir keine KI-Schulungen anbieten?",
    "What happens if we ignore AI literacy?",
    "Who enforces the AI literacy obligation?",
    "Haften wir für fehlende KI-Kompetenz?",
    "Gibt es Erleichterungen bei der KI-Kompetenz für KMU?",
    "Do SMEs get relief from AI literacy duties?",
    "Is AI literacy mandatory for freelancers?",
  ]) {
    const result = structured(await callTool("euaiact_answer_question", { question }));
    test(`literacy allow-list: no high-confidence answer to ${question}`,
      !(result.matched_question === "How do I implement AI literacy training (Art. 4)?" && result.confidence === "high"));
  }
  for (const question of [
    "What is AI literacy?",
    "Was bedeutet KI-Kompetenz?",
    "Welche Pflichten zur KI-Kompetenz gelten nach Artikel 4?",
    "Brauchen unsere Beschäftigten KI-Schulungen?",
    "What AI literacy duties apply to deployers?",
    "Welche Pflichten zur KI-Kompetenz gelten für Betreiber?",
    "Ab wann gilt die KI-Kompetenz-Pflicht?",
  ]) {
    const result = structured(await callTool("euaiact_answer_question", { question }));
    test(`literacy allow-list: direct question matches ${question}`, result.match_status === "matched" &&
      result.matched_question === "How do I implement AI literacy training (Art. 4)?");
  }
  {
    const { findFaqMatch } = await import("./dist/utils/faq-matching.js");
    for (const question of [
      "What is a high-risk AI system?",
      "Do high-risk AI systems require a risk management system?",
      "Do high-risk AI systems require a QMS under Article 9?",
      "Do high-risk AI systems need a QMS and AI literacy training?",
      "Brauchen Hochrisiko-KI-Systeme ein QMS nach Artikel 4?",
      "What is AI literacy enforcement?",
      "What AI literacy duties apply to deployers outside the EU?",
      "Welche Pflichten zur KI-Kompetenz gelten für Betreiber außerhalb der EU?",
      "Do we need AI literacy training to avoid fines?",
      "What is AI literacy and who enforces it?",
      "Ab wann gilt die KI-Kompetenz-Pflicht für Freiberufler?",
      "What is AI literacy under Article 50?",
      "What does Article 40 require for AI literacy?",
    ]) {
      const result = findFaqMatch(question);
      const ordinary = findBestMatch(question,
        faqDatabase.map((entry) => ({ ...entry, _search: `${entry.question} ${entry.keywords.join(" ")}` })), "_search");
      test(`FAQ allow-list: other wording uses normal matcher ${question}`,
        result.item?.id === ordinary.item?.id && result.score === ordinary.score && result.confidence === ordinary.confidence);
    }
    for (const question of [
      "  WHAT   IS AI LITERACY?!  ",
      "Was ist KI Kompetenz?",
      "What are the AI literacy obligations for a provider?",
      "What AI literacy requirements apply to deployers?",
      "Welche Anforderungen zur KI-Kompetenz gelten für Anbieter?",
      "Do we need AI literacy training?",
      "Brauchen wir KI-Schulung?",
      "Since when is AI literacy required?",
      "Since when does the AI literacy obligation apply?",
      "When do AI literacy duties apply?",
    ]) {
      const result = findFaqMatch(question);
      test(`literacy allow-list: bounded form matches ${question}`, result.item?.id === "faq-08-ai-literacy" && result.score === 1);
    }
  }
  for (const question of ["What does Article 40 say?", "What does Artikel 4a say?", "Article 4 and Article 50", "What are the fines for violating Article 4?", "Welche Bußgelder drohen bei Artikel 4?", "What are the penalties for AI literacy violations?",
    "Mit welchen Bußgeldern muss ich bei fehlender KI-Kompetenz rechnen?",
    "Wird fehlende KI-Kompetenz sanktioniert?",
    "Sind Ehrenamtliche von der KI-Kompetenz-Pflicht ausgenommen?",
    "Sind kleine Unternehmen von der KI-Schulung befreit?",
    "Are volunteers exempted from AI literacy obligations?",
    "Can a company be fined for missing AI literacy training?",
    "Does Article 4 AI literacy apply to providers outside the EU?",
    "Gilt die KI-Kompetenz-Pflicht für Unternehmen außerhalb der EU?",
    "Was ist der Anwendungsbereich der KI-Kompetenz-Pflicht?",
  ]) {
    const { findFaqMatch } = await import("./dist/utils/faq-matching.js");
    const result = findFaqMatch(question);
    test(`article alias does not force literacy: ${question}`, !(result.item?.id === "faq-08-ai-literacy" && result.score === 1));
  }
  const abstention = structured(await callTool("euaiact_answer_question", { question: "How do I bake a sourdough loaf?" }));
  test("FAQ abstention does not claim an accepted match", abstention.match_status === "no_match" && !("matched_question" in abstention) && abstention.article_references.length === 0);
  const registered = createServer()._registeredPrompts;
  const prompt = await registered["classify-my-system"].callback({ system_description: "A school timetable assistant" });
  test("classification prompt distinguishes sector from listed use", /never merely the sector/.test(prompt.messages[0].content.text) && /leave unknown facts out/.test(prompt.messages[0].content.text));
}

// ─── SIGNAL PRECEDENCE AND NEGATION (reported 29.09.2026) ──────────────────
// Nine explicit negative signals, generates_synthetic_content=false among them, came
// back "limited" because the description said "not generated text" and the Art. 50(4)
// keyword "generated text" matched inside the negation, then overrode the signal.
console.log("\n🧭 SIGNAL PRECEDENCE AND NEGATION");
{
  const NINE_NEGATIVES = {
    domain: "other", interacts_with_natural_persons: false, generates_synthetic_content: false,
    affects_fundamental_rights: false, uses_biometrics: false,
    is_safety_component_of_regulated_product: false, targets_children_or_vulnerable: false,
    performs_emotion_recognition_workplace_or_school: false, performs_social_scoring: false,
  };
  const EXTRACTION = "AI extraction of contract metadata (parties, dates, renewal, notice period) from executed contracts in a SharePoint library";

  const rNegated = structured(await callTool("euaiact_classify_system", {
    description: `${EXTRACTION}; the output is structured field values, not generated text.`,
    role: "deployer", signals: NINE_NEGATIVES,
  }));
  test("precedence: 'not generated text' no longer overrides generates_synthetic_content=false",
    rNegated.risk_classification === "minimal" && rNegated.basis === "signals");

  const rPlain = structured(await callTool("euaiact_classify_system", {
    description: `${EXTRACTION}; the output is structured field values that a paralegal verifies.`,
    role: "deployer", signals: NINE_NEGATIVES,
  }));
  test("precedence: the same call without the phrase stays minimal",
    rPlain.risk_classification === "minimal" && rPlain.basis === "signals");

  const rExplicitFalse = structured(await callTool("euaiact_classify_system", {
    description: `${EXTRACTION}; it also drafts AI-generated text summaries for lawyers.`,
    role: "deployer", signals: NINE_NEGATIVES,
  }));
  test("precedence: an explicit false for the Art. 50 signal wins over its keywords",
    rExplicitFalse.risk_classification === "minimal" && rExplicitFalse.basis === "signals");
  test("precedence: the discounted keyword is reported, not silently dropped",
    rExplicitFalse.matched_signals.some((m) => /not counted: generates_synthetic_content=false/.test(m)));

  const rTrue = structured(await callTool("euaiact_classify_system", {
    description: `${EXTRACTION}; the output is structured field values, not generated text.`,
    role: "deployer", signals: { ...NINE_NEGATIVES, generates_synthetic_content: true },
  }));
  test("precedence: generates_synthetic_content=true still returns limited",
    rTrue.risk_classification === "limited" && rTrue.basis === "signals");

  const rTextOnly = structured(await callTool("euaiact_classify_system", {
    description: "AI that writes marketing posts as generated text for social media",
    use_case: "Marketing",
  }));
  test("negation: an un-negated Art. 50 keyword still classifies on text alone",
    rTextOnly.risk_classification === "limited" && rTextOnly.basis === "text");

  const rNoBot = structured(await callTool("euaiact_classify_system", {
    description: "Nightly batch job with no chatbot or user interface that files invoices",
    signals: { uses_biometrics: false, performs_social_scoring: false },
  }));
  test("negation: 'no chatbot' is not an Art. 50(1) hit",
    rNoBot.risk_classification !== "limited");

  test("negation: the recruitment blocker still holds (Annex III text over partial negatives)",
    structured(await callTool("euaiact_classify_system", {
      description: "AI system that ranks and shortlists job applicants for recruitment",
      signals: NINE_NEGATIVES,
    })).risk_classification === "high-risk");

  const NEG = { negationAware: true };
  const phrase = ["generated text"];
  test("matcher: 'not generated text' is no match when negation-aware",
    scoreKeywordMatch("structured values, not generated text", phrase, undefined, NEG).matches.length === 0);
  test("matcher: 'text that is not generated' is no match when negation-aware",
    scoreKeywordMatch("returns text that is not generated", phrase, undefined, NEG).matches.length === 0);
  test("matcher: a contraction negates ('doesn't produce generated text')",
    scoreKeywordMatch("the tool doesn't produce generated text", phrase, undefined, NEG).matches.length === 0);
  test("matcher: an un-negated phrase still matches when negation-aware",
    scoreKeywordMatch("returns generated text for review", phrase, undefined, NEG).strongCount === 1);
  test("matcher: a negation does not reach into the next sentence",
    scoreKeywordMatch("It does not store data. It returns generated text.", phrase, undefined, NEG).strongCount === 1);
  test("matcher: 'not only' is not a negation",
    scoreKeywordMatch("not only chatbots but also voice bots", ["chatbot"], undefined, NEG).matches.length === 1);
  test("matcher: a later un-negated occurrence still counts",
    scoreKeywordMatch("not a chatbot today, but the chatbot ships next year", ["chatbot"], undefined, NEG).matches.length === 1);
  test("matcher: without the option the legacy behaviour is unchanged",
    scoreKeywordMatch("structured values, not generated text", phrase).strongCount === 1);

  const { TRANSPARENCY_GOVERNING_SIGNAL } = await import("./dist/tools/classify.js");
  test("precedence: every Art. 50 trigger names the signal that governs it",
    transparencyTriggers.every((trigger) => typeof TRANSPARENCY_GOVERNING_SIGNAL?.[trigger.id] === "string"));
}

// ─── 1.7.3: HARMONISED STANDARDS (EN 18286:2026) AND GUIDANCE STATUS ────────
console.log("\n📐 1.7.3: HARMONISED STANDARDS AND GUIDANCE STATUS");
{
  const a40 = structured(await callTool("euaiact_get_article", { article: "40" }));
  test("get_article(40): available, anchored at art_40 of the consolidated text",
    a40.available === true && a40.eurlex_url.endsWith("#art_40") && a40.eurlex_url.includes("CELEX:02024R1689-20260727"));
  test("get_article(40): names EN 18286:2026, Decision 2026/2274 and 14 October 2026",
    /EN 18286:2026/.test(a40.article.summary) && /2026\/2274/.test(a40.article.summary) && /14 October 2026/.test(a40.article.summary));
  test("get_article(40): presumption is limited to what a standard covers, and standards are voluntary",
    /to the extent the standards cover them/.test(a40.article.summary) && /voluntary/.test(a40.article.summary));
  test("get_article(40): states that no Section 2 standard is referenced yet",
    /no reference covering the Section 2 requirements/.test(a40.article.summary));
  test("get_article('Art. 40') resolves like '40'", structured(await callTool("euaiact_get_article", { article: "Art. 40" })).article?.number === "40");

  const a17 = structured(await callTool("euaiact_get_article", { article: "17" }));
  test("get_article(17): EN 18286:2026 with the Commission's presumption statement",
    /EN 18286:2026/.test(a17.article.summary) && /presumption of conformity with the Art\. 17 requirements it covers/.test(a17.article.summary));
  test("get_article(17): Omnibus Art. 17(2) SMEs and SMCs, Art. 17(4) and Art. 63(1)",
    /SMC/.test(a17.article.summary) && /Art\. 17\(4\)/.test(a17.article.summary) && /Art\. 63\(1\)/.test(a17.article.summary));
  test("get_article(17): ISO/IEC 42001 and ISO 13485 give no presumption under the AI Act; EN ISO 13485 keeps its MDR one",
    /ISO\/IEC 42001/.test(a17.article.summary) && /no presumption of conformity under the AI Act/.test(a17.article.summary) &&
    /EN ISO 13485 keeps the presumption it carries under the Medical Devices Regulation/.test(a17.article.summary));

  const a43 = structured(await callTool("euaiact_get_article", { article: "43" }));
  test("get_article(43): Annex VI for biometrics is conditional on standards for Section 2",
    /must follow Annex VII where such harmonised standards do not exist/.test(a43.article.summary));
  test("get_article(43): the old unconditional either-or wording is gone",
    !/providers must follow the conformity assessment procedure based on internal control set out in Annex VI, or the procedure/.test(a43.article.summary));
  test("get_article(43): EN 18286 does not open the Annex VI route on its own",
    /does not on its own open the Annex VI route/.test(a43.article.summary));

  const a6 = structured(await callTool("euaiact_get_article", { article: "6" }));
  test("get_article(6): Art. 6(5) guidelines due 2 Feb 2026, draft of 19 May 2026, still draft",
    /2 February 2026/.test(a6.article.summary) && /19 May 2026/.test(a6.article.summary) && /still describes them as draft/.test(a6.article.summary));

  const a50 = structured(await callTool("euaiact_get_article", { article: "50" }));
  test("get_article(50): dates incl. Art. 111(4), final guidelines and the adequate code",
    /2 August 2026/.test(a50.article.summary) && /111\(4\)/.test(a50.article.summary) &&
    /20 July 2026/.test(a50.article.summary) && /8 July 2026/.test(a50.article.summary) &&
    /not conclusive evidence of compliance/.test(a50.article.summary));

  const ob = structured(await callTool("euaiact_get_obligations", { role: "provider", risk_level: "high-risk" }));
  const ob17 = ob.obligations.find((o) => o.article === "Art. 17");
  const ob43 = ob.obligations.find((o) => o.article === "Art. 43");
  test("obligations: Art. 17 names EN 18286:2026 as voluntary", /EN 18286:2026/.test(ob17?.details ?? "") && /voluntary/.test(ob17?.details ?? ""));
  test("obligations: Art. 43 conditions Annex VI for biometrics", /available only where harmonised standards/.test(ob43?.details ?? ""));

  const iv = structured(await callTool("euaiact_annex_iv_checklist", {}));
  const item7 = iv.items.find((i) => i.number === 7);
  test("annex IV item 7: names EN 18286:2026 and the missing Section 2 standards",
    item7?.sub_items.some((x) => /EN 18286:2026/.test(x)) && item7?.sub_items.some((x) => /Chapter III, Section 2/.test(x)));

  for (const q of [
    "Is there a harmonised standard for the EU AI Act?",
    "Does ISO 42001 give a presumption of conformity under the AI Act?",
    "What is EN 18286?",
  ]) {
    const f = structured(await callTool("euaiact_answer_question", { question: q }));
    test(`faq: "${q}" matches the harmonised standards entry`,
      f.match_status === "matched" && /EN 18286:2026/.test(f.answer) && f.question === q);
  }
  for (const q of ["Is a quality management system (QMS) required, and what must it cover?", "What must a QMS under the AI Act contain?", "Do SMEs need a full quality management system?"]) {
    const f = structured(await callTool("euaiact_answer_question", { question: q }));
    test(`faq: "${q}" matches the QMS entry with Art. 17, 63(1) and EN 18286`,
      f.match_status === "matched" && /Art\. 17\(2\)/.test(f.answer) && /Art\. 63\(1\)/.test(f.answer) && /EN 18286:2026/.test(f.answer));
  }
  for (const q of ["What are the risk management requirements for high-risk AI?", "What is a risk management system under Article 9?", "Do deployers need a risk management system?"]) {
    const f = structured(await callTool("euaiact_answer_question", { question: q }));
    test(`faq: risk-management question stays off the QMS entry ("${q}")`, !/thirteen aspects in Art\. 17\(1\)/.test(f.answer));
  }
  const chatbot = structured(await callTool("euaiact_answer_question", { question: "Do AI chatbots need special disclosure or labelling?" }));
  test("faq: the chatbot question still matches its own entry", /Art\. 50\(1\)/.test(chatbot.answer) && !/EN 18286/.test(chatbot.answer));

  const { buildStandardsPayload, citedHarmonisedStandards, standardisationAreas, guidanceSources } = await import("./dist/knowledge/standards.js");
  const payload = buildStandardsPayload();
  test("standards: exactly one cited standard, EN 18286:2026 for Art. 17",
    citedHarmonisedStandards.length === 1 && citedHarmonisedStandards[0].reference === "EN 18286:2026" &&
    JSON.stringify(citedHarmonisedStandards[0].ai_act_provisions_covered) === JSON.stringify(["Art. 17"]));
  test("standards: OJ act is enacted law, published and in force on 14 October 2026, no restriction",
    citedHarmonisedStandards[0].oj_publication.status === "enacted_oj" &&
    citedHarmonisedStandards[0].oj_publication.published === "2026-10-14" &&
    citedHarmonisedStandards[0].oj_publication.entry_into_force === "2026-10-14" &&
    citedHarmonisedStandards[0].oj_publication.restriction === null);
  test("standards: ten request areas, only quality management has a reference",
    standardisationAreas.length === 10 && standardisationAreas.filter((a) => a.oj_reference).map((a) => a.area).join() === "quality management");
  test("standards: ISO/IEC 42001 is listed as not harmonised and without presumption",
    payload.not_harmonised_under_the_ai_act.some((x) => x.reference === "ISO/IEC 42001" && /no presumption of conformity/.test(x.note)));
  test("standards: guidance keeps its status (draft, final, adequate code)",
    guidanceSources.find((g) => g.id === "guidelines_high_risk_classification_draft")?.status === "commission_guideline_draft" &&
    guidanceSources.find((g) => g.id === "guidelines_transparency_art50")?.status === "commission_guideline_final" &&
    guidanceSources.find((g) => g.id === "code_transparency_ai_generated_content")?.status === "code_adequate_voluntary_tool");
  test("standards: no guidance source is labelled as law",
    guidanceSources.every((g) => g.status !== "enacted_oj"));
  const ELI_2274 = "http://data.europa.eu/eli/dec_impl/2026/2274/oj";
  test("standards: every source URL is the OJ ELI or an official Commission https page",
    payload.sources.every((x) => x.url === ELI_2274 || x.url.startsWith("https://digital-strategy.ec.europa.eu/")) &&
    guidanceSources.every((g) => g.url.startsWith("https://digital-strategy.ec.europa.eu/")) &&
    payload.sources.some((x) => x.url === ELI_2274));
  test("standards: review date is an ISO date", /^\d{4}-\d{2}-\d{2}$/.test(payload.reviewed_on));

  const { SERVER_INSTRUCTIONS } = await import("./dist/constants.js");
  test("instructions: point to euaiact://standards and call standards voluntary",
    /euaiact:\/\/standards/.test(SERVER_INSTRUCTIONS) && /voluntary/.test(SERVER_INSTRUCTIONS));

  // Fable gate, 20.10.2026: every "only" or "not yet" statement about standards carries the review date, so it
  // cannot silently turn false when the next reference is published.
  const { standardsReviewedOnText, STANDARDS_REVIEWED_ON } = await import("./dist/knowledge/standards.js");
  const reviewed = standardsReviewedOnText();
  test("standards: the review date renders as prose", reviewed === "21 December 2026" && STANDARDS_REVIEWED_ON === "2026-12-21" &&
    standardsReviewedOnText("2027-01-05") === "5 January 2027");
  test("standards: instructions, Art. 43 obligation, Annex IV item 7, FAQ and resource summary are dated",
    SERVER_INSTRUCTIONS.includes(`as of ${reviewed}`) &&
    (ob43?.details ?? "").includes(`As of ${reviewed}`) &&
    item7?.sub_items.filter((x) => x.includes(reviewed)).length === 2 &&
    payload.summary.startsWith(`As of ${reviewed}`) &&
    structured(await callTool("euaiact_answer_question", { question: "What is EN 18286?" })).answer.startsWith(`As of ${reviewed}`));
  test("get_article(50): the guidelines are stated as published on 20 July 2026, not adopted on that date",
    /published its Guidelines on the Art\. 50 transparency obligations on 20 July 2026/.test(a50.article.summary) &&
    !/adopted Guidelines/.test(a50.article.summary));
}

// ─── 1.7.4: NO SMITHERY ROUTE ───────────────────────────────────────────────
// Smithery shuts down its proxy, run.tools URLs, accounts and CLI on 31 October 2026. Nothing this package or the
// hosted pages publish may send a user there; the direct endpoint is https://mcp.lexbeam.com/mcp.
console.log("\n🔌 1.7.4: NO SMITHERY ROUTE");
{
  const site = await import("./dist/site/front-page.js");
  const readme = readFileSync(new URL("./README.md", import.meta.url), "utf8");
  const surfaces = { "front page": site.frontPageHtml(), "llms.txt": site.llmsText(), README: readme };
  for (const [name, text] of Object.entries(surfaces)) {
    test(`${name}: no run.tools URL, no Smithery CLI, no Smithery link`,
      !/run\.tools/i.test(text) && !/@smithery\/cli/i.test(text) && !/smithery\.ai/i.test(text));
  }
  test("README: the direct endpoint is the documented remote route",
    readme.includes("### Any other MCP client") && readme.includes("`https://mcp.lexbeam.com/mcp`"));
}

// ─── HARMONISED STANDARDS CHECK (weekly Official Journal watch) ────────────
// euaiact://standards states which references exist as of STANDARDS_REVIEWED_ON. The weekly
// "Harmonised standards" workflow asks the Publications Office Cellar whether a new act
// appeared. Offline here: the recorded answer of 20.10.2026 pins the known positive, Decision
// (EU) 2026/2274, and every way the check can fail must end in "undetermined", never in
// "no change".
console.log("\n📡 HARMONISED STANDARDS CHECK");
{
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const watch = await import("./scripts/standards-watch.mjs");
  const { citedHarmonisedStandards, STANDARDS_REVIEWED_ON } = await import("./dist/knowledge/standards.js");
  const RECORDED = "tests/fixtures/standards/cellar-2026-10-20.json";
  const reviewedFile = JSON.parse(readFileSync("tests/fixtures/standards/reviewed-acts.json", "utf8"));
  const plan = watch.watchPlan(citedHarmonisedStandards, reviewedFile.acts);
  const recorded = JSON.parse(readFileSync(RECORDED, "utf8"));
  const answer = (keep, extra = []) => ({
    head: recorded.head,
    results: { ...recorded.results, bindings: [...recorded.results.bindings.filter(keep), ...extra] },
  });
  const literal = (value) => (value === undefined ? undefined : { type: "literal", value });
  const row = (via, celex, { date, title, rel, target } = {}) => Object.fromEntries(Object.entries({
    via: literal(via), celex: literal(celex), date: literal(date), title: literal(title),
    rel: rel && { type: "uri", value: `http://publications.europa.eu/ontology/cdm#${rel}` }, target: literal(target),
  }).filter(([, value]) => value !== undefined));
  const all = () => true;
  // Dates relative to the review date, so a re-read moves one constant and no test.
  const daysAfterReview = (days) => new Date(Date.parse(STANDARDS_REVIEWED_ON) + days * 86400000).toISOString().slice(0, 10);
  const check = (json, today = STANDARDS_REVIEWED_ON, known = plan.known) =>
    watch.assess(watch.parseResults(json), { known, reviewedOn: STANDARDS_REVIEWED_ON, today });
  const report = (outcome) => watch.renderReport(outcome);

  test("standards check: watches the decision the server cites and the number of its standard",
    plan.decisions.join() === "32026D2274" && plan.standardNumbers.join() === "18286" && plan.known.has("32026D2274"));
  const query = watch.buildQuery(plan);
  test("standards check: one query asks by legal basis, title, link and a control",
    ["\"32012R1025\"^^xsd:string", "\"32024R1689\"^^xsd:string", "harmonised.standard.*2024/1689|2026/2274|18286",
      "VALUES ?target { \"32026D2274\"^^xsd:string }", "\"32026R1744\"^^xsd:string"].every((needle) => query.includes(needle)) &&
    ["legal-basis", "title", "link", "control"].every((via) => query.includes(`BIND("${via}" AS ?via)`)));

  const base = check(recorded);
  test("standards check: the recorded answer returns the known positive by legal basis and title, plus the control",
    base.status === "no-change" && base.exitCode === 0 && base.knownPositiveFoundBy.join() === "legal-basis,title" &&
    base.newActs.length === 0 && base.actsSeen === 1 && report(base).startsWith("## Harmonised standards check: NO CHANGE"));

  const noLegalBasis = check(answer((b) => b.via.value !== "legal-basis"));
  const noTitle = check(answer((b) => b.via.value !== "title"));
  const noControl = check(answer((b) => b.via.value !== "control"));
  const empty = check(answer(() => false));
  test("standards check: without the known positive or the control an empty answer is undetermined, never no change",
    [noLegalBasis, noTitle, noControl, empty].every((outcome) => outcome.status === "undetermined" && outcome.exitCode === 1 &&
      report(outcome).includes("UNDETERMINED") && !report(outcome).includes("NO CHANGE")) &&
    /legal-basis search did not return the known positive 32026D2274/.test(noLegalBasis.reasons.join()) &&
    /title search/.test(noTitle.reasons.join()) && /control/.test(noControl.reasons.join()) && empty.reasons.length === 3);

  const unreadable = [{}, { head: { vars: [] } }, { head: { vars: [] }, results: { bindings: [{ via: literal("other"), celex: literal("1") }] } }]
    .map((json) => { try { watch.parseResults(json); return false; } catch { return true; } });
  const failed = watch.undetermined("HTTP 202 with an empty body", { reviewedOn: STANDARDS_REVIEWED_ON, today: STANDARDS_REVIEWED_ON });
  test("standards check: an answer of another shape is rejected, and a failed request reports undetermined",
    unreadable.every(Boolean) && failed.exitCode === 1 && report(failed).includes("HTTP 202 with an empty body") &&
    report(failed).includes("not a \"no change\" result"));

  const title = "Commission Implementing Decision (EU) 2027/412 of 3 March 2027 on the harmonised standards for high-risk AI systems drafted in support of Regulation (EU) 2024/1689";
  const series = check(answer(all, [row("legal-basis", "32027D0412", { date: "2027-03-03", title }), row("title", "32027D0412", { date: "2027-03-03", title })]));
  test("standards check: a new decision in the series is a change, reported with its title and EUR-Lex link",
    series.status === "change" && series.exitCode === 2 && series.newActs.map((act) => act.celex).join() === "32027D0412" &&
    series.newActs[0].foundBy.join() === "legal-basis,title" && report(series).includes("CHANGE: 1 act in the Official Journal") &&
    report(series).includes("https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32027D0412"));

  // Shaped like the links Cellar holds for Decision (EU) 2021/1182, the medical devices series,
  // whose ten amending acts and consolidated versions the live link search returns.
  const linked = [
    row("link", "32027D0950", { date: "2027-06-01", rel: "resource_legal_amends_resource_legal", target: "32026D2274" }),
    row("title", "32027D0950", { date: "2027-06-01", title: "Commission Implementing Decision (EU) 2027/950 amending Implementing Decision (EU) 2026/2274 as regards the withdrawal of the reference of harmonised standard EN 18286:2026" }),
    row("link", "02026D2274-20270602", { rel: "act_consolidated_consolidates_resource_legal", target: "32026D2274" }),
    row("link", "32026D2274R(01)", { rel: "resource_legal_corrects_resource_legal", target: "32026D2274" }),
  ];
  const amended = check(answer(all, linked));
  test("standards check: an amendment, a consolidated version and a corrigendum of 2026/2274 are changes",
    amended.status === "change" && amended.newActs.map((act) => act.celex).join() === "02026D2274-20270602,32026D2274R(01),32027D0950" &&
    ["(consolidates 32026D2274)", "(corrects 32026D2274)", "found by link title (amends 32026D2274)"].every((text) => report(amended).includes(text)));

  const reviewedPlan = watch.watchPlan(citedHarmonisedStandards,
    ["32027D0950", "02026D2274-20270602", "32026D2274R(01)"].map((celex) => ({ celex, reviewed_on: "2027-06-10", note: "test" })));
  test("standards check: acts recorded in reviewed-acts.json keep the check quiet",
    check(answer(all, linked), STANDARDS_REVIEWED_ON, reviewedPlan.known).status === "no-change" &&
    Array.isArray(reviewedFile.acts) && reviewedFile.acts.every((act) =>
      /^\d[0-9A-Z()-]+$/.test(act.celex) && /^\d{4}-\d{2}-\d{2}$/.test(act.reviewed_on) && act.note?.trim().length > 0));

  const day60 = check(recorded, daysAfterReview(60));
  const day61 = check(recorded, daysAfterReview(61));
  const staleChange = check(answer(all, linked), daysAfterReview(61));
  test("standards check: a review 60 days old is current, 61 days is due, and the warning rides on a change",
    day60.status === "no-change" && day60.review.age === 60 && !report(day60).includes("Warning") &&
    day61.status === "review-due" && day61.exitCode === 3 && report(day61).includes("REVIEW DUE: no new act, but STANDARDS_REVIEWED_ON is 61 days old") &&
    staleChange.status === "change" && report(staleChange).includes("Warning: the review is older than the limit"));

  const cli = (...args) => spawnSync(process.execPath, ["scripts/check-standards.mjs", ...args], { encoding: "utf8" });
  const scratch = mkdtempSync(join(tmpdir(), "lexbeam-standards-check-"));
  try {
    const withoutPositive = join(scratch, "without-positive.json");
    writeFileSync(withoutPositive, JSON.stringify(answer((b) => b.celex.value !== "32026D2274")));
    const quiet = cli("--response", RECORDED, "--today", STANDARDS_REVIEWED_ON);
    const blind = cli("--response", withoutPositive, "--today", STANDARDS_REVIEWED_ON);
    const due = cli("--response", RECORDED, "--today", daysAfterReview(61));
    test("standards check: the command exits 0, 1 and 3 on the recorded answer, the answer without the positive, and a due review",
      quiet.status === 0 && quiet.stdout.includes("NO CHANGE") && blind.status === 1 && blind.stdout.includes("UNDETERMINED") &&
      due.status === 3 && due.stdout.includes("REVIEW DUE"));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  const workflow = readFileSync(".github/workflows/standards-check.yml", "utf8");
  test("standards check: the workflow runs on Mondays and on demand, opens one issue, and uses no secret",
    /cron: "\d+ \d+ \* \* 1"/.test(workflow) && workflow.includes("workflow_dispatch:") && workflow.includes("issues: write") &&
    workflow.includes("npm run --silent check:standards -- --report standards-report.md") && workflow.includes("if: failure()") &&
    workflow.includes("cat standards-report.md") && workflow.includes("gh issue comment") && !workflow.includes("secrets."));
}

// ─── RELATED ROUTES ─────────────────────────────────────────────────────────
// The classifier reports the most severe route. With include_related_routes it also names
// the further routes the signals match. Every call goes through an MCP client, so input
// and output pass the advertised schemas.
console.log("\n🧭 RELATED ROUTES");
{
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const client = new Client({ name: "related-routes", version: "1.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([createServer().connect(serverSide), client.connect(clientSide)]);
  const { tools } = await client.listTools();
  const call = (name, args) => client.callTool({ name, arguments: args });
  const classify = (args) => call("euaiact_classify_system", args);
  const on = (...keys) => Object.fromEntries(keys.map((key) => [key, true]));

  const tool = tools.find(({ name }) => name === "euaiact_classify_system");
  test("related routes: the option and the output field are advertised and optional",
    tool.inputSchema.properties.include_related_routes?.type === "boolean" &&
    !("default" in (tool.inputSchema.properties.include_related_routes ?? {})) &&
    !(tool.inputSchema.required ?? []).includes("include_related_routes") &&
    tool.outputSchema.properties.related_routes?.type === "array" &&
    !tool.outputSchema.required.includes("related_routes"));

  // Expected routes are written out by hand from the statute, not read from the server.
  const emotion = on("performs_emotion_recognition_workplace_or_school");
  const scoring = on("performs_social_scoring", "social_scoring_unrelated_context");
  const live = on("uses_biometrics", "biometric_realtime", "biometric_law_enforcement", "biometric_publicly_accessible_space");
  const remote = on("uses_biometrics", "biometric_remote_identification");
  const verification = on("uses_biometrics", "biometric_sole_purpose_verification");
  const product = on("is_safety_component_of_regulated_product", "requires_third_party_conformity_assessment");
  const synthetic = on("generates_synthetic_content");
  const interaction = on("interacts_with_natural_persons");
  const EMOTION = "prohibited performs_emotion_recognition_workplace_or_school Art. 5, Art. 5(1)(f)";
  const LIVE = "prohibited biometric_publicly_accessible_space Art. 5, Art. 5(1)(h)";
  const REMOTE = "high_risk biometric_remote_identification Annex III(1), Art. 6(2), Art. 26(10) [1]";
  const PRODUCT = "high_risk is_safety_component_of_regulated_product Art. 6(1), Annex I";
  const SYNTHETIC = "transparency_duty generates_synthetic_content Art. 50, Art. 50(2), Art. 50(4)";
  const INTERACTION = "transparency_duty interacts_with_natural_persons Art. 50, Art. 50(1)";
  const LISTED_USE = {
    critical_infrastructure: "high_risk domain Annex III(2), Art. 6(2) [2]",
    education: "high_risk domain Annex III(3), Art. 6(2) [3]",
    employment: "high_risk domain Annex III(4), Art. 6(2), Art. 26(7), Art. 27 [4]",
    law_enforcement: "high_risk domain Annex III(6), Art. 6(2) [6]",
    migration: "high_risk domain Annex III(7), Art. 6(2) [7]",
    justice: "high_risk domain Annex III(8), Art. 6(2) [8]",
  };
  const denied = Object.fromEntries(Object.keys(tool.inputSchema.properties.signals.properties)
    .filter((key) => key !== "domain").map((key) => [key, false]));
  const cases = [
    ["ranks applicants, talks to them, infers emotions at work", { domain: "employment", ...interaction, ...emotion }, "prohibited", [LISTED_USE.employment, INTERACTION]],
    ...Object.entries(LISTED_USE).map(([domain, route]) => [`listed use ${domain} beside a prohibition`, { domain, ...emotion }, "prohibited", [route]]),
    ...["biometrics", "essential_services", "health", "gpai", "product_safety", "other"].map((domain) =>
      [`domain ${domain} alone adds no route`, { domain, ...emotion }, "prohibited", []]),
    ["three prohibitions", { ...scoring, ...live, ...emotion }, "prohibited", [LIVE, EMOTION]],
    ["legacy scoring signal and a second prohibition", { ...on("performs_social_scoring_by_public_authority", "social_scoring_unjustified_or_disproportionate"), ...emotion }, "prohibited", [EMOTION]],
    ["live identification is not listed when remote identification is denied", { ...scoring, ...live, biometric_remote_identification: false }, "prohibited", []],
    ["live identification is not listed for sole-purpose verification", { ...scoring, ...live, ...verification }, "prohibited", []],
    ["Annex III(1) is not repeated beside Art. 5(1)(h)", { ...live, ...remote }, "prohibited", []],
    ["a listed use beside Art. 5(1)(h)", { ...live, domain: "law_enforcement" }, "prohibited", [LISTED_USE.law_enforcement]],
    ["remote identification beside another prohibition", { ...remote, ...emotion }, "prohibited", [REMOTE]],
    ["real-time biometrics without a named use", { ...on("uses_biometrics", "biometric_realtime"), ...emotion }, "prohibited", []],
    ["biometrics for law enforcement without a named use", { ...on("uses_biometrics", "biometric_law_enforcement"), ...emotion }, "prohibited", []],
    ["verification-only biometrics stay excluded", { ...verification, ...emotion }, "prohibited", []],
    ["the verification exclusion wins over a contradictory identification signal", { ...verification, ...remote, ...emotion }, "prohibited", []],
    ["verification-only biometrics in a listed use", { ...verification, domain: "employment", ...interaction }, "high-risk", [INTERACTION]],
    ["regulated product beside a prohibition", { ...product, ...emotion }, "prohibited", [PRODUCT]],
    ["regulated product without the conformity fact", { ...on("is_safety_component_of_regulated_product"), ...emotion }, "prohibited", []],
    ["regulated product without third-party assessment", { ...product, requires_third_party_conformity_assessment: false, domain: "employment", ...synthetic }, "high-risk", [SYNTHETIC]],
    ["three high-risk grounds and two duties", { ...remote, ...product, domain: "law_enforcement", ...synthetic, ...interaction }, "high-risk", [PRODUCT, LISTED_USE.law_enforcement, SYNTHETIC, INTERACTION]],
    ["both Art. 50 duties", { ...synthetic, ...interaction }, "limited", [INTERACTION]],
    ["one route only", { domain: "employment" }, "high-risk", []],
    ["denied signals add nothing", { ...denied, domain: "employment", ...emotion }, "prohibited", [LISTED_USE.employment]],
    ["context signals add nothing", { ...on("affects_fundamental_rights", "targets_children_or_vulnerable"), ...emotion }, "prohibited", []],
    ["everything denied", { ...denied, domain: "other" }, "minimal", []],
  ];
  const seen = [];
  const shown = ({ route, signal, relevant_articles, annex_iii_category }) =>
    `${route} ${signal} ${relevant_articles.join(", ")}${annex_iii_category ? ` [${annex_iii_category.number}]` : ""}`;
  for (const [label, signals, risk, expected] of cases) {
    const answer = (await classify({ signals, include_related_routes: true })).structuredContent;
    const routes = answer?.related_routes;
    seen.push(...(routes ?? []).map((route) => ({ risk, ...route })));
    const actual = routes?.map(shown);
    const ok = answer?.risk_classification === risk && canonicalize(actual ?? null) === canonicalize(expected);
    if (!ok) console.log(`     got ${answer?.risk_classification}: ${JSON.stringify(actual)}`);
    test(`related routes: ${label}`, ok);
  }

  // Left out, not empty, where the signals did not decide the result.
  for (const [label, args] of [
    ["incomplete social scoring facts", { signals: { ...on("performs_social_scoring"), ...emotion, domain: "employment" } }],
    ["the verification exclusion", { signals: { ...verification, ...interaction } }],
    ["an open biometric purpose", { signals: { ...on("uses_biometrics"), ...interaction } }],
    ["an open Art. 6(1) condition", { signals: { ...on("is_safety_component_of_regulated_product"), ...interaction } }],
    ["a text match beside signals", { description: "credit scoring of loan applicants", signals: { domain: "essential_services" } }],
    ["a text match without signals", { description: "customer service chatbot" }],
    ["no input", {}],
  ]) {
    const plain = await classify(args);
    const asked = await classify({ ...args, include_related_routes: true });
    test(`related routes: left out for ${label}`, !asked.isError && JSON.stringify(asked) === JSON.stringify(plain));
  }

  const withText = async (description, signals) =>
    (await classify({ description, signals, include_related_routes: true })).structuredContent?.related_routes;
  test("related routes: free text adds no route",
    canonicalize(await withText("A recruitment chatbot that ranks job applicants", emotion) ?? null) === "[]");
  const travel = await withText("Verification of travel documents at the border", { domain: "migration", ...emotion });
  test("related routes: Annex III(7) names the travel document exclusion", /point \(d\) excludes the verification of travel documents/.test(travel?.[0]?.note));

  const besideProhibition = seen.filter(({ risk, route }) => risk === "prohibited" && route !== "prohibited");
  test("related routes: beside a prohibition every note says that the route does not make the practice lawful",
    besideProhibition.length >= 10 && besideProhibition.every(({ note }) =>
      note.includes("does not lift the Art. 5 prohibition") && note.includes("does not make the prohibited practice lawful")));
  test("related routes: only a prohibited route cites Art. 5",
    seen.length > 0 && seen.every(({ route, relevant_articles }) =>
      (route === "prohibited") === relevant_articles.some((article) => /^Art\. 5(\(|$)/.test(article))));
  test("related routes: every Annex III route points to the separate Art. 6(3) assessment",
    seen.some(({ annex_iii_category }) => annex_iii_category) &&
    seen.every(({ annex_iii_category, note }) => !annex_iii_category || note.includes("euaiact_assess_art6_3_exception")));

  // Every single signal, pair and triple: without the option the answers are those of 1.7.6,
  // byte for byte, and with it nothing but the new array differs.
  const { domain: domainField, ...flags } = tool.inputSchema.properties.signals.properties;
  const atoms = [...domainField.enum.map((value) => ["domain", value]), ...Object.keys(flags).map((key) => [key, true])];
  const combinations = [];
  for (let i = 0; i < atoms.length; i++) {
    for (let j = i; j < atoms.length; j++) {
      for (let k = j; k < atoms.length; k++) {
        const chosen = [...new Set([i, j, k])];
        if (j === k && i !== j) continue;
        if (new Set(chosen.map((index) => atoms[index][0])).size === chosen.length) combinations.push(Object.fromEntries(chosen.map((index) => atoms[index])));
      }
    }
  }
  const COMBINATIONS = 2681;
  // Recorded with the 1.7.6 build (1acceea). It changes only when a default answer changes.
  const DEFAULT_DIGEST = "275210bb3d4b69ee8202b8db1c42f00401ad44d95981f32ecd41ec7cd484c615";
  const defaults = createHash("sha256");
  let onlyTheArrayDiffers = true;
  for (const signals of combinations) {
    const plain = await classify({ signals, role: "provider" });
    defaults.update(JSON.stringify(plain));
    const { related_routes, ...rest } = (await classify({ signals, role: "provider", include_related_routes: true })).structuredContent ?? {};
    const decided = plain.structuredContent.basis === "signals" && plain.structuredContent.risk_classification !== "insufficient_information";
    if (JSON.stringify(rest) !== JSON.stringify(plain.structuredContent) || Array.isArray(related_routes) !== decided) onlyTheArrayDiffers = false;
  }
  const digest = defaults.digest("hex");
  if (digest !== DEFAULT_DIGEST) console.log(`     ${combinations.length} combinations, digest ${digest}`);
  test("related routes: default answers equal 1.7.6 for every signal, pair and triple", combinations.length === COMBINATIONS && digest === DEFAULT_DIGEST);
  test("related routes: the option changes nothing but the new array", onlyTheArrayDiffers);

  // The full assessment decides from the same facts and must name the same routes.
  const fact = (fact_id, value) => ({ fact_id, value, origin: "explicit_structured_input", verification: "caller_asserted", evidence_reference_ids: [] });
  const purpose = "Supports its users with a defined task.";
  const profileFor = (signals) => {
    const group = (fields) => Object.fromEntries(Object.entries(fields)
      .filter(([signal]) => signals[signal] !== undefined).map(([signal, field]) => [field, fact(`fact.${signal.replaceAll("_", ".")}`, signals[signal])]));
    return {
      profile_version: "1.0",
      identity: { system_name: fact("system.name", "Synthetic product") },
      intended_use: { intended_purpose: fact("intended.purpose", purpose), reasonably_foreseeable_uses: [] },
      role_facts: { roles: [fact("role.provider", "provider")] },
      geography: { jurisdictions: [fact("jurisdiction.de", "Germany")], used_in_eu: fact("geo.eu", true), affected_person_groups: [] },
      ...(signals.domain && { annex_iii: { domain: fact("domain", signals.domain), purpose: fact("domain.purpose", purpose) } }),
      annex_i: { annex_i_legislation: [], ...group({ is_safety_component_of_regulated_product: "product_or_safety_component", requires_third_party_conformity_assessment: "third_party_conformity_assessment_required" }) },
      biometric_and_practices: group({
        uses_biometrics: "uses_biometrics", biometric_remote_identification: "remote_biometric_identification", biometric_realtime: "realtime_operation",
        biometric_law_enforcement: "law_enforcement_use", biometric_publicly_accessible_space: "publicly_accessible_space",
        performs_emotion_recognition_workplace_or_school: "emotion_recognition_workplace_or_education",
        performs_social_scoring: "social_scoring", social_scoring_unrelated_context: "social_scoring_unrelated_context",
      }),
      transparency: group({ interacts_with_natural_persons: "interacts_with_natural_persons", generates_synthetic_content: "generates_or_manipulates_synthetic_content" }),
    };
  };
  const blocks = [scoring, { ...live, ...remote }, emotion, remote, product, { domain: "employment" }, synthetic, interaction];
  const ROUTE_NAMES = { prohibited: "prohibited", "high-risk": "high_risk", limited: "transparency_duty" };
  const differences = [];
  let compared = 0;
  for (let mask = 1; mask < 2 ** blocks.length; mask++) {
    const signals = Object.assign({}, ...blocks.filter((_, index) => mask & (1 << index)));
    const quick = (await classify({ signals, role: "provider", include_related_routes: true })).structuredContent ?? {};
    const legal = (await call("euaiact_assess_system", profileFor(signals))).structuredContent.legal_classification;
    const named = [...new Set([ROUTE_NAMES[quick.risk_classification], ...(quick.related_routes ?? []).map(({ route }) => route)])];
    // Its high-risk probe receives the Art. 5(1)(h) signals too and then stops at the
    // prohibition, so beside Art. 5(1)(h) the assessment names no high-risk route.
    const expected = signals.biometric_publicly_accessible_space ? named.filter((route) => route !== "high_risk") : named;
    compared++;
    if (legal.status !== "determined" || legal.routes.map(({ route }) => route).join() !== expected.join()) {
      differences.push(`${Object.keys(signals).join("+")}: ${named} | ${legal.routes.map(({ route }) => route)}`);
    }
  }
  if (differences.length > 0) console.log(`     ${differences.slice(0, 5).join("\n     ")}`);
  test("related routes: all 255 combinations of eight complete fact sets agree with the full assessment", compared === 255 && differences.length === 0);
  await client.close();
}

// ─── SUMMARY ────────────────────────────────────────────────────────────────
console.log(`\n${"=".repeat(50)}`);
console.log(`RESULTS: ${pass} passed, ${fail} failed out of ${pass + fail} tests`);
if (fail === 0) {
  console.log("🎉 ALL TESTS PASS");
} else {
  console.log("⚠️ FAILURES DETECTED - FIX BEFORE SHIP");
}
process.exit(fail > 0 ? 1 : 0);
