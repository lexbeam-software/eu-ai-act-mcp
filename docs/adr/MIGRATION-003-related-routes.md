# Optional related routes in the quick classifier

Proposed for 1.8.0. This change affects the atomic tool `euaiact_classify_system` and its guided prompt. The assessment profile and decision envelope retain their versions.

## Why preserve the first result?

Existing callers rely on a single risk tier. A developer investigating a recruitment product also needs to see which uses require separate review. Previously, a caller had to remove a supplied fact and classify again to uncover a lower-priority match. That can change the question being answered.

## Contract

- With `include_related_routes` omitted or false, return exactly the existing fields. The guided prompt requests the option. Clients with cached tool schemas should refresh the tool list before using it.
- With the option true, add `related_routes`. Each entry is one additional matched rule in classifier order. Keep citations, signals and caveats separate. Two different signals can lead to the same route name. Use the signal to distinguish them.
- Use the existing rule order once. Only structured matches qualify. Never turn a missing predicate, verification exclusion, or a text keyword into an extra route. A minimal, unresolved or text-based primary result has an empty list. An empty list cannot establish that all other routes were examined.
- Retain the primary prohibition and scope any alert to the matched practice. Do not list the same public-space identification practice again as an independent biometric use. Independent product, domain or transparency checks can still match.
- Suggest a read-only follow-up with known inputs. For high-risk checks with a supplied role, pass the matching Annex and category to the obligations tool. In other cases offer the article lookup. Never supply invented answers to the exception assessment.

## Verification and rollback

Run `npm run verify`, `npm run verify:release` and `npm run demo -- --routes`. The classifier tests compare default and extended responses, execute suggested calls, and check one combined example against the full assessment. Existing assessment hashes must remain unchanged. Clients can omit the option to restore the previous response shape. Before downgrading the server, remove the option from requests since earlier versions reject unknown fields.
