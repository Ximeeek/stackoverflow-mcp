# Validation record

Validated on 2026-12-08. Local environment: Windows x64, Node.js 24.18.1.
Reports contain bounded public-source metadata, never helper cookies or profiles.

The audit repairs and their current checks are recorded separately in
[audit-resolution.md](audit-resolution.md). The results below are historical
validation of the original 1.0.1 source, not verification of the repaired revision.

Current audit-repair validation: 195 project tests and 190 deterministic audit
probes pass; the isolated source archive also installs, builds and passes every
offline check. The new full live pass records 28 successes and one answer timeout
in 29 calls across 27 tools; the identical answer succeeds on its separate retry.
All ten targeted audit reproducers pass on 1.0.2. These results and the retained
failure are linked from the audit resolution.

The final automatic-mode acceptance run passed **29 calls covering all 27 tools,
with zero failures**, from `2026-12-08T08:18:38.684Z` to
`2026-12-08T08:23:47.782Z`. It used six-second request spacing, no credentials and
no manual verification. See [the complete report](live-validation-automatic.json).
Search and question listing used labeled API discovery; linked questions and all
original-content reads used native HTML. Final offline status confirmed that
automatic mode retained its recovered helper transport.

## Offline and clean-source checks

At code commit `a7462a4d5a69adbbe3479583decf3a7bb8e0bec1`:

- TypeScript check and build pass.
- All **93 automated tests** pass.
- Raw stdio discovery requesting MCP `2024-11-05` passes, exposing **27 unique
  tools**, a resource and a prompt. The independent working directory stays
  clean; discovery makes no network requests and starts no helper.
- The actual public GitHub source ZIP installs with
  `npm ci --include=dev --no-audit --no-fund`, builds, passes the same 93 tests
  and passes the independent-cwd health check. That archive is 140,143 bytes
  compressed and 409,687 bytes expanded; SHA-256:
  `5C12BE3D6F0C373B7EDC6FAAC08551C9FEA20687335B4FB5C41EA78AAC1B4B2E`.
- Hosted CI passes on Windows and Ubuntu, each with Node 22 and Node 24:
  https://github.com/Ximeeek/stackoverflow-mcp/actions/runs/48018371839.
- The GitHub archive contains the source and package manifests and stays below
  the hub's compressed and extracted archive limits.

The hub's `catalog.rs`, `setup.rs` and `health.rs` are byte-identical between the
audited revision `1257fac310554be34ab4b6b5dc9d5411bc2c3eca` and the current checked
revision `95eb8d090774cbd00a115f8cb4ea57234d449fd6`. No hub repository is modified.
This admission statement describes the historical pre-admission verification.
The current hub admits this source; see [the current compatibility contract](../HUB-COMPATIBILITY.md).
This repair run does not re-run the hub's complete desktop/client lifecycle.

### Patch validation

The final documentation commit's Ubuntu/Node 24 CI exposed a timing-dependent
test assumption: an independently queued request can still be within its own
deadline when the first request expires. Version 1.0.1 advances a controlled test
clock past both deadlines before checking that expired queued reads never start.
It preserves the production transport behavior validated by the complete live
run above and updates package/protocol version metadata. The failure is retained
at https://github.com/Ximeeek/stackoverflow-mcp/actions/runs/48019319148.

## Live evidence and limits

Live calls use the real MCP stdio server and public Stack Overflow endpoints.
An earlier successful read does not turn a later timeout or 429 into a success.
The source imposed cooldowns during earlier broad runs from this IP, including
runs with six seconds between request starts. These failures exposed a transport
problem: new anonymous HTTP probes were being mixed with successful browser
reads. Automatic mode now retains the helper after its first successful recovery.
Reported source cooldowns still apply; there is no claim that every route or IP
remains admitted permanently.

| Evidence file | Observed result |
| --- | --- |
| [Initial run](live-validation-initial.json) | Question, answers and comments worked; other reads hit verification, test-assumption failures and source cooldowns. |
| [Research surfaces](live-validation-research.json) | Comments, timeline, tags, tag wiki, public user/profile posts and both Atom feeds passed. The script incorrectly selected a title-only revision and rejected a valid empty synonym table. |
| [History correction](live-validation-history.json) | Revision history, an exact body-source revision and the valid empty synonym table passed after correcting those assumptions. |
| [Native listing](live-validation-listing.json) | Native TypeScript question listing passed unattended. |
| [Repeated core run](live-validation.json) | Native tag access and search repeated successfully; a later question timeout and source cooldown prevented an uninterrupted run. |
| [First release run](live-validation-release.json) | Original question, comments, answer windows, exact answer, two-question batch and related sidebar passed. Linked listing stalled; later native reads were blocked by a source cooldown. |
| [Cooldown evidence](live-validation-release-research.json) | Explicit source 429/cooldown errors, retaining retry-after metadata. |
| [Release core and discovery](live-validation-final.json) | Search, original question, comments, answer windows, exact answer and batch passed again. API linked-question fallback passed. A legitimate omitted sidebar exposed an overstrict test assertion; subsequent native reads were rate limited. |
| [Sidebar correction](live-validation-focused.json) | Corrected sidebar check passed. Other reads retained the source cooldown rather than returning fabricated empty data. |
| [Helper research validation](live-validation-solver.json) | All 12 calls passed: revision history/source, timeline, tags/wiki/synonyms, public profile/posts, two feeds, code and reference extraction. No manual verification. |
| [Complete automatic acceptance](live-validation-automatic.json) | All 29 calls across all 27 tools passed after retaining the recovered helper transport. Search and listing fallbacks are labeled; linked-question discovery succeeded on native HTML. |

Native question reads were recovered through the unattended local FlareSolverr
helper, without manual verification. Official API discovery was separately
verified. Search fallback explicitly identifies its question-only API source,
matching differences, quota and backoff. Linked fallback uses the actual API
relationship endpoint. Original post/comment/history content is never replaced
with API bodies.

An omitted related sidebar returns `sidebarPresent=false`, an empty visible
window and `coverage.exhaustive=false`. This does not mean no related questions
exist. Title-only revisions may have no source view. Empty synonym tables are
valid source states. No test infers that unavailable content was deleted.

## Reproduce

```sh
npm ci --include=dev --no-audit --no-fund
npm run check
npm run build
npm test
npm run test:health
npm run test:live -- --full
```

For paced live checks in PowerShell:

```powershell
$env:STACKOVERFLOW_REQUEST_INTERVAL_MS = '6000'
npm run test:live -- --full --output=docs/live-validation-local.json
```

The live suite is opt-in, can provision the documented Windows helper and exits
nonzero on failures. Reports record source/fetch times and transport separately
from successful assertion checks. `--tools=name,name` selects a bounded subset;
include `get_post_revisions` with `get_revision`, and `get_comments` with
`get_comment`, to obtain their current source IDs. Do not restart a run to evade
a reported source cooldown. `fresh` skips content caching, not cooldowns.
