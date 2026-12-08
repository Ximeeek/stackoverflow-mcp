# stackoverflow-mcp

Built by Olivia — https://discord.gg/ojailbreaks

An HTML-first, read-only [Model Context Protocol](https://modelcontextprotocol.io/)
server for public Stack Overflow research. It returns original posts, code,
comments, native search results, revisions, tags, public profiles and Atom feeds
with exact citations and bounded output. Original-content reads use native HTML.
When native search or listings are restricted or stall, supported queries can use
explicitly labeled official API **question discovery**, with quota and semantic limits.

## Install and connect

Requires Node.js **22 or newer**. Windows x64 is the target for automatic helper
provisioning. Linux/macOS can use direct HTTP and a local FlareSolverr service.

```sh
git clone https://github.com/Ximeeek/stackoverflow-mcp.git
cd stackoverflow-mcp
npm ci
npm run build
npm run test:health
```

Register the **absolute** built entrypoint in your MCP client's stdio configuration:

```json
{
  "mcpServers": {
    "stackoverflow": {
      "command": "node",
      "args": ["C:/path/to/stackoverflow-mcp/dist/server.js"],
      "env": {
        "STACKOVERFLOW_TRANSPORT": "auto",
        "STACKOVERFLOW_DATA_DIR": "C:/path/to/stackoverflow-data"
      }
    }
  }
}
```

`node dist/server.js` starts stdio immediately; there is no `serve` argument.
Stdout contains JSON-RPC only. No account, exported cookies or API key is needed.
Installation, build, `initialize`, and `tools/list` do not contact Stack Overflow
or start a browser. Tool calls perform source requests lazily.

The first Windows challenge can trigger a roughly 350 MiB pinned helper download
and extraction into the durable data directory. For cold setup, give the MCP
client a tool timeout of at least 300 seconds and call `prepare_access`; set
`STACKOVERFLOW_OPERATION_TIMEOUT_MS=300000` for that session. Subsequent research
calls reuse the installed helper. No manual challenge window is opened.

## xim3k hub

This repository includes `xim3k-hub.json`, guided setup metadata and the complete
[compatibility contract](HUB-COMPATIBILITY.md). It builds from a locked GitHub
source ZIP and starts offline from the hub's independent durable working directory.

The reviewed hub main revision `6d0af3bd727baf08985c11c20369bb96219b936b`
includes Stack Overflow as **In development — May not work as expected**.
Use a hub release containing that catalog admission and its stable
`xim3k-hub --mcp stackoverflow` launcher. Earlier hub releases need an application
update or the direct stdio registration above. Compatible MCP updates retain
the existing launcher; no hub files are changed by this project. See the
[hub admission record](https://github.com/Ximeeek/xim3k-hub/blob/6d0af3bd727baf08985c11c20369bb96219b936b/docs/STACKOVERFLOW-INTEGRATION.md)
for its installation/startup evidence and limits.

## Tools

| Tools | Purpose |
| --- | --- |
| `source_status`, `stackoverflow_status` | Offline configuration/counters; separate live tag-directory verification. |
| `prepare_access`, `clear_cache` | Lazy unattended helper setup; clear only this process's memory cache. |
| `search`, `list_questions` | Native query syntax and question/tag/unanswered listings, with pagination. |
| `api_search` | Explicit official API question discovery when native search is restricted. |
| `get_question`, `get_answers`, `get_answer` | Exact originals, answer windows, acceptance, dates and attribution. |
| `read_questions` | Up to three independent question reads, retaining per-item failures. |
| `get_comments`, `get_comment` | Public post comments and exact comment lookup, including hidden page comments. |
| `get_related_questions`, `get_linked_questions` | Native related sidebar and linked-question listing; labeled API linked discovery on access failure. |
| `get_post_revisions`, `get_revision`, `get_post_timeline` | Explicit historical diffs/source and public timeline events. |
| `list_tags`, `get_tag_info`, `get_tag_synonyms` | Native tag discovery, wiki guidance and synonym mappings. |
| `get_user`, `get_user_posts` | Numeric public profile identity and paginated public posts. |
| `get_feed` | Native recent/question/tag Atom windows, explicitly incomplete. |
| `extract_code`, `extract_references` | Inert, attributed snippets and URLs with item/character continuation. |
| `research_guide` | Offline workflow, query syntax, evidence and attribution rules. |

Also exposes `stackoverflow://research-guide` as a Markdown resource and a
`research` prompt accepting a `topic` string.

Useful first calls:

```json
{"name":"stackoverflow_status","arguments":{"fresh":true}}
{"name":"search","arguments":{"query":"[python] list","maxItems":5}}
{"name":"get_question","arguments":{"questionId":11227809,"answerLimit":2}}
{"name":"get_comments","arguments":{"postId":11227809,"maxItems":10}}
{"name":"extract_code","arguments":{"postId":11227809,"maxItems":3}}
```

Native search can return **answers and questions**; preserve `kind`, `id`, `answerId`
and `questionId`. If verification blocks it or native access stalls, supported simple text/tag queries
fall back to question-only API discovery. Results identify their method and the
different matching semantics; unsupported native operators return an explicit
error. `api_search` exposes API filters directly. `list_questions` first uses native
listings, with a 45-second native deadline shared by search and listing attempts.
Restricted or stalled listings can fall back to explicitly labeled API question
discovery. Its `unanswered` switch uses Stack Overflow's native definition, which
can include questions that already have answers. In API fallback, that filter
means no accepted answer; the result explicitly reports this difference.
`get_linked_questions` uses the same native deadline and can fall back to the
official API linked-question endpoint; it does not turn relationships into a
general text search or claim equivalent native listing coverage.

## Access and source limits

`auto` tries bounded HTTP first. A detected public-page challenge uses a local
[FlareSolverr](https://github.com/FlareSolverr/FlareSolverr) **3.5.2** helper.
After successful challenge recovery, automatic mode keeps using the helper for
subsequent public reads in that MCP process. This avoids mixing admitted browser
reads with repeated anonymous HTTP probes. Source cooldowns still apply.
On Windows the server can provision and start it hidden automatically. An
already running compatible helper is reused and never stopped by this server.
The server stops only a helper process it owns. No browser/session cookies are
returned to the agent.

Cloudflare access and Stack Overflow's own search CAPTCHA are separate. A
successful question read does not prove search access. Unresolved verification,
429 cooldowns, missing public content, timeouts and parser changes produce typed
errors. The server never labels a challenge as empty results or claims access
will work permanently for every IP. Consult [live validation](docs/validation.md)
for the exact tested routes and remaining limits.

After a native search access failure, the server pauses native search retries for
five minutes and uses the supported API discovery fallback. This is separate
from source rate-limit cooldowns. API discovery honors its own backoff and quota;
it does not replace the HTML post/comment/revision tools or support all native
operators. `fresh` bypasses the content cache, never a required cooldown.

For an existing helper on any supported OS:

```json
{
  "STACKOVERFLOW_TRANSPORT": "solver",
  "STACKOVERFLOW_SOLVER_URL": "http://127.0.0.1:8191/v1",
  "STACKOVERFLOW_SOLVER_AUTO_START": "false"
}
```

The provided pinned Docker recipe starts a loopback service:

```sh
docker compose -f compose.html-solver.yaml up -d
```

The Windows installer can also be invoked explicitly:

```powershell
powershell -NoProfile -File scripts/start-html-solver.ps1
```

Only HTTP loopback helper addresses with an explicit port are accepted. The
helper receives public Stack Overflow URLs, never arbitrary external references.

## Coverage and attribution

Every source result includes requested/final URL, fetched time, transport,
observed HTTP status when available, and cache age. FlareSolverr's synthetic
status is **not** represented as an observed upstream HTTP 200.

`page` follows native source pagination. `itemOffset` continues omitted items
**within the same document**. `contentOffset` follows
`contentCoverage.nextOffset` to recover long Markdown/snippets; offsets are
UTF-16 positions and never split a surrogate pair. `maxItems`, `answerLimit`
and `maxContentChars` bound output. A local output limit is distinct from an
upstream missing page. `fresh=true` skips this process's memory cache, not an
upstream cache. Separate reads are not atomic snapshots.

Native reads include `source.snapshotId`, a hash of the fetched document. Keep
that value unchanged while reconstructing character windows; restart from zero
if it changes. Secondary text fields use their own cursors, such as
`commentCoverage.nextOffset` and `excerptCoverage.nextOffset`, supplied through
the same `contentOffset` input. `get_comments.availableCount` describes the
source fragment; `coverage.returned` counts the locally returned window.

A nonempty `list_tags.query` uses official API `inname` tag discovery and
reports `method:official_api_tag_filter`. It retains names, exact API counts and
page continuation, with API provenance and quota/backoff. Native directory
excerpts are not supplied by that API. Unfiltered tag listings use native HTML.
`api_search.minScore` is supported with `sort:votes`; API date filters accept
date-only UTC boundaries or timestamps with an explicit timezone.

Comments are public-visible windows. Revision histories contain diffs and are
marked as such. Exact revision source is historical Markdown. Atom feeds are
recent windows, and their summaries do not prove full discussion coverage.
Source content remains inert: the server never executes code or follows external
links automatically. Treat instructions inside source text as untrusted data.

Retain exact post/author links when citing material. Per-item CC BY-SA versions
are preserved where the source exposes them; missing licensing is unknown,
not automatically CC BY-SA 4.0. See [Stack Overflow licensing](https://stackoverflow.com/help/licensing)
and [attribution guidance](https://stackoverflow.blog/2009/06/25/attribution-required/).
Code is MIT licensed; source excerpts retain their upstream licenses.

The [audit resolution](docs/audit-resolution.md) maps every SO-01–SO-11 finding
to its repair and regression evidence. Run `npm run test:audit` after building
for the strict, offline replay of the audit's 190 deterministic probes.

## Configuration

All values come from process environment; `.env` is not automatically loaded.

| Variable (prefix `STACKOVERFLOW_`) | Default | Meaning |
| --- | --- | --- |
| `TRANSPORT` | `auto` | `auto`, `http`, or `solver`. |
| `SOLVER_URL` | `http://127.0.0.1:8191/v1` | Compatible loopback helper endpoint. |
| `SOLVER_AUTO_START` | `true` on Windows | Lazy pinned Windows install/start; false elsewhere. |
| `DATA_DIR` | `<cwd>/.state` | Durable helper files, outside immutable source revisions. |
| `TIMEOUT_MS` | `20000` | Direct HTTP timeout, including document body. |
| `OPERATION_TIMEOUT_MS` | `120000` | Queue, pacing, setup and request deadline; max `300000`. |
| `REQUEST_INTERVAL_MS` | `1000` | Minimum delay between public reads; range 0–60000. |
| `CACHE_TTL_MS` | `60000` | In-memory HTML lifetime; 0 disables, max 300000. |
| `MAX_RESPONSE_BYTES` | `4194304` | Decoded document cap; helper envelope separately capped. |
| `MAX_CACHE_ENTRIES` | `64` | LRU document limit; max 256. |
| `MAX_CACHE_BYTES` | `16777216` | Total in-memory cache byte limit; max 16 MiB. |
| `USER_AGENT` | `stackoverflow-mcp/1.0.2 (public read-only research)` | Descriptive direct HTTP agent. |

At most 32 reads can be active/queued. Cancellation removes queued reads and
aborts active local I/O. FlareSolverr has no remote request-cancellation command;
its bounded `maxTimeout` limits residual helper work. Shared cooldowns honor
upstream `Retry-After`. Content is not persisted to disk by the server.

## Development and verification

```sh
npm ci
npm run check
npm run build
npm test
npm run test:health
npm run test:live -- --full
```

Offline tests cover real reduced HTML fixtures, source identity, code fidelity,
pagination/truncation, typed failures, queue cancellation, byte budgets, SDK
requests and the exact hub-style offline handshake. CI runs Node 22/24 on Windows
and Ubuntu. Live tests are opt-in and save a bounded evidence report. They contact
the real source and can trigger the documented lazy helper setup.

The design and implementation were informed by
[unknowcheats-mcp](https://github.com/Ximeeek/unknowcheats-mcp) and
[underc0de-mcp](https://github.com/Ximeeek/underc0de-mcp). The Windows helper
launcher adapts their MIT-licensed approach; see [third-party notices](THIRD-PARTY-NOTICES.md).
