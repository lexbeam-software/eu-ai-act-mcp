import type { ClassifySignals, RelatedRoute } from "../schemas/classify.js";
import { annexIIICategories, type HighRiskCategory } from "../knowledge/annex-iii.js";

/**
 * The checks that turn structured signals into a route. The classifier reports the first
 * one that matches as its result, `related_routes` lists the ones after it. Both read the
 * predicates and citations from here, so there is one copy of each rule.
 */

/**
 * The Annex III areas `signals.domain` decides on its own. `biometrics` and
 * `essential_services` are absent on purpose: points 1 and 5 list narrow uses with express
 * exclusions (one-to-one verification, detection of financial fraud), so the area alone
 * does not establish one of them.
 */
const DOMAIN_TO_ANNEX_III: Partial<Record<string, number>> = {
  critical_infrastructure: 2,
  education: 3,
  employment: 4,
  law_enforcement: 6,
  migration: 7,
  justice: 8,
};

export function annexIIICategory(number: number): HighRiskCategory {
  return annexIIICategories.find((category) => category.number === number)!;
}

/** The Annex III category `signals.domain` establishes, if it establishes one. */
export function categoryForDomain(s: ClassifySignals): HighRiskCategory | undefined {
  const number = s.domain && DOMAIN_TO_ANNEX_III[s.domain];
  return number ? annexIIICategory(number) : undefined;
}

export interface SignalRoute {
  route: RelatedRoute["route"];
  /** The signal that names the use. A route that needs several names the deciding one. */
  signal: keyof ClassifySignals;
  matches: (s: ClassifySignals) => boolean;
  articles: (s: ClassifySignals) => string[];
  category?: (s: ClassifySignals) => HighRiskCategory | undefined;
  /**
   * What must also hold before the route is listed beside another result. The primary
   * result carries a confidence and a caveat for a loose match; a related route does not,
   * so it is listed only when the signals name the regulated use without contradiction.
   */
  listedBesideAnother?: (s: ClassifySignals) => boolean;
  note: (s: ClassifySignals) => string;
}

const ART_6_3_NOTE =
  "The Art. 6(3) exception is not assessed here; use euaiact_assess_art6_3_exception.";

export const socialScoringRoute: SignalRoute = {
  route: "prohibited",
  signal: "performs_social_scoring",
  matches: (s) =>
    !!(s.performs_social_scoring || s.performs_social_scoring_by_public_authority) &&
    (s.social_scoring_unrelated_context === true ||
      s.social_scoring_unjustified_or_disproportionate === true),
  articles: () => ["Art. 5", "Art. 5(1)(c)"],
  // First in the decision order, so it is always the reported result and never listed.
  note: () => "",
};

export const realtimeIdentificationRoute: SignalRoute = {
  route: "prohibited",
  signal: "biometric_publicly_accessible_space",
  matches: (s) =>
    !!(s.uses_biometrics && s.biometric_realtime && s.biometric_law_enforcement && s.biometric_publicly_accessible_space),
  articles: () => ["Art. 5", "Art. 5(1)(h)"],
  listedBesideAnother: (s) =>
    s.biometric_remote_identification !== false && !s.biometric_sole_purpose_verification,
  note: () =>
    "Separate prohibited practice: real-time remote biometric identification in publicly accessible spaces for law enforcement. The narrow exceptions in Art. 5(1)(h) need a separate legal review, including the authorisation under Art. 5(3).",
};

export const workplaceEmotionRoute: SignalRoute = {
  route: "prohibited",
  signal: "performs_emotion_recognition_workplace_or_school",
  matches: (s) => !!s.performs_emotion_recognition_workplace_or_school,
  articles: () => ["Art. 5", "Art. 5(1)(f)"],
  note: () =>
    "Separate prohibited practice: inferring emotions in the workplace or in education institutions. The exception for medical or safety reasons requires a legal review.",
};

export const biometricsRoute: SignalRoute = {
  route: "high_risk",
  signal: "biometric_remote_identification",
  matches: (s) =>
    !!s.uses_biometrics &&
    !s.biometric_sole_purpose_verification &&
    !!(s.biometric_remote_identification || s.biometric_law_enforcement || s.biometric_realtime),
  articles: () => [...annexIIICategory(1).relevantArticles, "Art. 6(2)"],
  category: () => annexIIICategory(1),
  // Real-time operation or a law-enforcement user is not a use Annex III(1) lists. And
  // point 1 covers biometrics only "in so far as their use is permitted", so the signals
  // that establish the Art. 5(1)(h) prohibition do not establish this ground as well.
  listedBesideAnother: (s) =>
    s.biometric_remote_identification === true && !realtimeIdentificationRoute.matches(s),
  note: () =>
    `Remote biometric identification is high-risk under Annex III(1)(a) in so far as its use is permitted under Union or national law. ${ART_6_3_NOTE}`,
};

export const regulatedProductRoute: SignalRoute = {
  route: "high_risk",
  signal: "is_safety_component_of_regulated_product",
  matches: (s) =>
    !!s.is_safety_component_of_regulated_product && s.requires_third_party_conformity_assessment === true,
  articles: () => ["Art. 6(1)", "Annex I"],
  note: () =>
    "High-risk under Art. 6(1): safety component of a product under Annex I that requires third-party conformity assessment.",
};

/** Points 6 and 7 open with the same reservation as point 1. */
const DOMAIN_NOTES: Partial<Record<number, string>> = {
  6: "Annex III(6) covers the use in so far as it is permitted under Union or national law.",
  7: "Annex III(7) covers the use in so far as it is permitted under Union or national law; point (d) excludes the verification of travel documents.",
};

export const listedUseRoute: SignalRoute = {
  route: "high_risk",
  signal: "domain",
  matches: (s) => categoryForDomain(s) !== undefined,
  articles: (s) => [...categoryForDomain(s)!.relevantArticles, "Art. 6(2)"],
  category: categoryForDomain,
  note: (s) => {
    const { number } = categoryForDomain(s)!;
    return [
      `High-risk under Annex III(${number}), because signals.domain states that the system performs a use listed there.`,
      DOMAIN_NOTES[number],
      ART_6_3_NOTE,
    ].filter(Boolean).join(" ");
  },
};

export const syntheticContentRoute: SignalRoute = {
  route: "transparency_duty",
  signal: "generates_synthetic_content",
  matches: (s) => !!s.generates_synthetic_content,
  articles: () => ["Art. 50", "Art. 50(2)", "Art. 50(4)"],
  note: () =>
    "Providers mark generated content in a machine-readable format (Art. 50(2)), with exceptions such as assistive standard editing. Art. 50(4) binds deployers only for deep fakes and for text published to inform the public on matters of public interest.",
};

export const directInteractionRoute: SignalRoute = {
  route: "transparency_duty",
  signal: "interacts_with_natural_persons",
  matches: (s) => !!s.interacts_with_natural_persons,
  articles: () => ["Art. 50", "Art. 50(1)"],
  note: () =>
    "Providers ensure that people are informed that they are interacting with an AI system, unless this is obvious or a statutory exception applies (Art. 50(1)).",
};

/** The order in which the classifier decides, most severe first. */
const DECISION_ORDER: readonly SignalRoute[] = [
  socialScoringRoute,
  realtimeIdentificationRoute,
  workplaceEmotionRoute,
  biometricsRoute,
  regulatedProductRoute,
  listedUseRoute,
  syntheticContentRoute,
  directInteractionRoute,
];

// Recitals 63 and 137: neither a high-risk classification nor compliance with a
// transparency duty indicates that the use is lawful.
const BESIDE_PROHIBITION =
  "This does not lift the Art. 5 prohibition: meeting the requirements of this route does not make the prohibited practice lawful.";
const BESIDE_HIGH_RISK = "Applies in addition to the high-risk requirements (Art. 50(6)).";

function noteBeside(primary: SignalRoute, related: SignalRoute, s: ClassifySignals): string {
  const note = related.note(s);
  if (related.route === "prohibited") return note;
  if (primary.route === "prohibited") return `${note} ${BESIDE_PROHIBITION}`;
  if (primary.route === "high_risk" && related.route === "transparency_duty") return `${note} ${BESIDE_HIGH_RISK}`;
  return note;
}

/**
 * The routes the signals match besides the one the classifier reports. Call it only for a
 * result the signals decided: the first match in decision order is then that result.
 */
export function relatedRoutes(s: ClassifySignals): RelatedRoute[] {
  const [primary, ...further] = DECISION_ORDER.filter((candidate) => candidate.matches(s));
  return further
    .filter((candidate) => candidate.listedBesideAnother?.(s) ?? true)
    .map((candidate) => {
      const category = candidate.category?.(s);
      return {
        route: candidate.route,
        signal: candidate.signal,
        // The Annex III(1) and (6) entries also cite neighbouring Art. 5 practices. Here
        // that would read as a prohibition the signals matched, so only a prohibited route
        // cites Art. 5.
        relevant_articles: [...new Set(candidate.articles(s))].filter(
          (article) => candidate.route === "prohibited" || !article.startsWith("Art. 5("),
        ),
        annex_iii_category: category ? { number: category.number, name: category.name } : null,
        note: noteBeside(primary!, candidate, s),
      };
    });
}
