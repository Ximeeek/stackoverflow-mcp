# Stack Overflow MCP audit resolution

Date: 2026-12-08. Repaired package: `stackoverflow-mcp 1.0.2`.
Original audit: `audit-stackoverflow/STACKOVERFLOW_MCP_AUDIT.md`, dated 2026-12-08,
against the installed `5800582` / 1.0.1 revision.

All eleven confirmed issue groups are repaired. No known implementation defect
from SO-01 through SO-11 remains open. The original audit and its recorded
evidence were preserved; the repeatable regression replay lives in this source
repository and tests the local build.

## Finding-by-finding result

| Finding | Repair | Regression evidence |
| --- | --- | --- |
| SO-01: duplicate sidebar records and score titles | Parse each actual title once, retain its separate score and deduplicate by question ID before item windowing. | `tests/parser-audit.test.ts`: two-anchor sidebars, duplicate records, linked sidebar and item boundaries. |
| SO-02: silently ineffective tag filter | Nonempty queries use official API `/2.3/tags?inname=…`, with explicit API method/provenance, matching-name validation, API counts, pagination and missing-excerpt disclosure. Unfiltered listings remain native HTML. | `tests/discovery.test.ts`, `tests/service-tags.test.ts`: positive/impossible queries, all sort mappings, page/local windows, ignored filters, malformed responses, shared quota/backoff/cancellation/deadlines. |
| SO-03: approved aliases falsely absent | Read the native approved-alias section independently from proposed/votable rows; retain approved/proposed status. Confirm emptiness only when all relevant sections are recognized. Unknown or malformed sections remain explicit. | Sanitized current-native-shaped `synonyms-approved.html`; approved-plus-proposed, duplicate, unknown/empty and malformed-row parser tests. |
| SO-04: challenge 429 bypasses recovery | Classify explicit `cf-mitigated: challenge` or bounded challenge chrome before rate-limit handling. Genuine throttling still honors numeric/date `Retry-After`; stop prefix reads and preserve errors. | `tests/transport.test.ts`: challenge/genuine/header disagreement, bounded prefix, broken stream, solver and HTTP-only cases. |
| SO-05: unusable feed cursor | Expose and honor feed `contentOffset` through the real MCP schema. Reassemble more than 24,000 characters, beyond the maximum per-call window. | `tests/mcp.test.ts`: actual SDK continuation and exact reconstruction. |
| SO-06: inaccessible `minScore` | Expose, validate and forward `minScore` to the API `min` parameter. Reject it for non-vote sorts before any source traffic. | SDK discovery/outgoing URL and rejected-input tests; discovery sort/filter controls. |
| SO-07: unbounded timeline comments | Bound timeline and revision comments with recoverable `commentCoverage`; expose timeline character continuation. Preserve text and UTF-16 boundaries. | SDK reconstruction tests plus bounds tests, including surrogate pairs. |
| SO-08: empty solver comments fail | Accept an empty status-200 comment fragment only when requested/final numeric comment routes match. Empty unrelated documents still fail. | Transport matrix for matching, redirected, mismatched, non-200 and non-comment cases. |
| SO-09: wrong source identity accepted | Compare requested identity, final route and independent body hints. Guard profiles/listings, questions/answers/extractions, revisions, timeline, comments, feeds and linked listings. Reject conflicting canonicals, invalidate cache and retain bounded provenance. | `tests/service-audit.test.ts`: same-host redirects, correct-route/wrong-body fixtures, cache eviction, case-insensitive UUIDs through replay, valid vanity URLs and answer-parent redirects. |
| SO-10: commenter misattributed as post author/license | Restrict post metadata to its ownership/signature/metadata, excluding comments, source bodies and quotations. Missing ownership/license stays unknown; deleted authors and explicit post licenses remain attributable. | Parser fixtures for absent, deleted, edited-only, quoted and explicit metadata, with independent comment attribution. |
| SO-11: singular tag counts unknown | Accept both `question` and `questions`; retain raw/approximate metadata and avoid parsing an abbreviated count as a trailing integer. | Singular/plural/abbreviated parser controls. |

The tag filter was checked against current native page code. The native widget
uses a page-bound POST to `/filter/tags-for-index`; neither the old `filter`
query nor `tagfilter` GET query applied the requested filter. The API route is
deliberately disclosed, including its quotas and different metadata. No bounded
local page scan is presented as corpus-wide filtering.

## Additional robustness and operational repairs

- Atom feed IDs and self links require the exact Stack Overflow origin and
  supported feed route. Short `/q/Q#A` and native long answer links retain the
  answer identity. Plaintext Atom markup remains literal text.
- Pagination cannot advertise a backward/same-page continuation; anomalous
  source links are recorded. Conflicting canonical IDs remain explicit and
  cause exact service reads to fail.
- Secondary text uses consistent recoverable `<field>Coverage` windows.
  Listing/batch schemas also expose `contentOffset`, so no new cursor points to
  an SDK-stripped input. API fallback paths forward that offset.
- API dates accept valid date-only UTC boundaries and explicit-timezone ISO
  timestamps consistently; invalid calendar dates and ambiguous times fail
  before source traffic.
- Comment count semantics remain backward compatible: `returnedCount` keeps its
  historical source-fragment meaning; additive `availableCount` and
  `returnedCountMeaning` explain it. `coverage.returned` counts the local window.
- Parse and identity diagnostics retain validated requested/final public routes,
  fetched time, transport and status provenance without copying source bodies.
  Helper-reported status stays distinct from directly observed upstream status.
- Every native result exposes `source.snapshotId`, a SHA-256 hash of the exact
  fetched document. Reassembly can detect snapshot drift between calls; callers
  should restart at zero if that token changes.
- Ignored helper readiness/preparation cancellation and stalled readiness bodies
  cannot pin queue drainage or shutdown. Expired work remains bounded, and
  stale readiness is cleared after a failed probe.
- Helper installation publishes the verified runtime and completion marker as a
  transaction. Failures restore the previous runtime/marker; failed restoration
  retains the recoverable backup. Interrupted downloads clean partial archives.
  Fault tests exercise extraction failure, missing executable, backup/publish
  failure, marker write/move/partial replacement, first-install cleanup and lock
  timeout with isolated real filesystem transactions.

Revision-comment references are excluded from source identity hints and chrome
permalinks, and short answer timeline links prioritize the answer fragment.
These controls prevent the new identity guards from rejecting valid content.

The audit's retracted vanity-profile hypothesis remains retracted: valid slug
routes are preserved and checked against the numeric profile header. No
coalescing guarantee was invented, and explicitly incomplete public windows
were not relabeled as complete discussions.

## Verification

- Required dependency install, TypeScript check and build pass.
- Project tests: **195 passed, zero failed/skipped/cancelled** on Windows x64,
  Node.js 24.18.1.
- Strict original-audit replay: **190/190 passed**: 65 parser/service, 18 public
  SDK and 107 transport/fallback/configuration probes. The process exits nonzero
  for any failed assertion. It makes no source requests and does not overwrite
  the original audit evidence.
- Raw MCP `2024-11-05` stdio health check passes with **27 unique tools**, local
  status, no network/helper startup during discovery, clean independent working
  directory and clean closure.
- A clean Git source archive at code commit
  `241fc054f6ad57f87d2b06b900a8b6102f332677` installs, checks, builds and passes
  the full project suite, strict audit replay and health check. It is 194,439
  bytes compressed / 685,404 bytes expanded, within both hub limits. See
  [the reproducible archive result](audit-clean-source.json).
- Live validation and targeted original reproducers are retained in
  [the full-tool report](audit-live-full.json) and
  [the focused audit report](audit-live-reproducers.json). The full pass made
  **29 calls across all 27 tools: 28 succeeded and one exact-answer read timed
  out at 120,010 ms**. The identical answer ID succeeded on
  [its isolated retry](audit-live-answer-retry.json) in **14,902 ms**. Thus every
  tool has a successful live result, while the first timeout remains recorded.
  All **10 focused audit reproducers passed** against MCP version 1.0.2,
  including filtered positive/impossible tag queries, six approved C# aliases,
  unique sidebar titles, feed continuation, score filtering, timeline bounds and
  valid vanity user listings. SO-04/08 transport failure shapes and SO-09/10
  reduced-source failures additionally use deterministic fixtures; they are not
  falsely described as naturally occurring live failures in this repair run.

`scripts/audit-regression.mjs` preserves original probe IDs. It corrects the
original PA-025 throw-expectation bug, updates PA-015 for recoverable text
coverage, makes the root-path fixture platform neutral and strengthens loose
challenge/API error assertions. Passing counts describe those finite fixtures,
not a measured production reliability percentage.

## Hub compatibility

The current public `Ximeeek/xim3k-hub` contract was read at
`6d0af3bd727baf08985c11c20369bb96219b936b`, including
`docs/ADDING-MCPS.md`, `docs/STACKOVERFLOW-INTEGRATION.md`,
`docs/COMPATIBILITY.md`, catalog/setup validators, health and runtime code.
The hub already admits this source; stale pre-admission documentation and local
status were corrected.

The source keeps stable ID `stackoverflow`, all 27 tool names, schema-1
manifests, Node >=22, frozen npm installation, `node dist/server.js` with no
arguments, stdio-only protocol output, existing environment meanings and durable
data/helper paths. New inputs and metadata are additive. No hub file, checkout,
catalog, installed package, personal client setting or shared helper was changed.
See [HUB-COMPATIBILITY.md](../HUB-COMPATIBILITY.md).

## Commits

Each repair is a focused conventional commit with relevant regression evidence:

| Commit | Change |
| --- | --- |
| `233a219` | Native parser identities, attribution, synonyms, sidebars and counts. |
| `4c59a76` | 429 challenge recovery, empty comments and transport diagnostics. |
| `9e85093` | Transactional helper installation and rollback fault tests. |
| `2b73475` | Bounded readiness and cancellation/closure cleanup. |
| `880219b` | Validated API tag discovery with shared operational controls. |
| `ddde2ef` | Exact service identity, tag filter dispatch, provenance and offset forwarding. |
| `269e177` | Public schemas, recoverable bounds, API inputs and research guidance. |
| `7ecc41f` | Current admitted hub compatibility documentation and contract checks. |
| `13a42ce` | Strict offline audit replay wired into the CI matrix. |
| `0c5f773` | Consistent package/protocol/user-agent version 1.0.2. |
| `241fc05` | Focused live audit reproducers through actual MCP stdio. |

## Verification boundaries

No confirmed audit defect is deliberately deferred. Upstream admission,
throttling, changing markup and public visibility remain source-controlled
conditions and produce explicit errors.

This run physically executes Windows/Node 24. Windows/Ubuntu and Node 22/24 CI
remain configured, with the strict audit replay added, but new hosted runs are
not claimed before publication. The clean archive uses npm's available package
cache/network; helper download/extraction failure paths use fixtures, not a new
378 MB helper download. Disk/ACL faults and long lock/startup timeouts use
controlled fault injection/short equivalent budgets. Real production API quota
exhaustion, arbitrary future layouts and every timing interleaving are not
claimed as physically exercised. These are limits of finite validation, not
unrepaired SO-01–SO-11 findings.
