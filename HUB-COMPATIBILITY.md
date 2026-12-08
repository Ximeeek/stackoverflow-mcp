# xim3k hub compatibility

Stable ID: `stackoverflow`. Repository: `Ximeeek/stackoverflow-mcp`. Tracked branch: `main`.
Manifest: `xim3k-hub.json`, schema 1. Runtime: Node.js 22 or newer.
Install: `npm ci --include=dev --no-audit --no-fund`; build: `npm run build`.
Launch: `node dist/server.js`, no arguments, stdio only.

## Catalog admission

The source contract was checked read-only on 2026-12-08 against xim3k-hub main
revision `6d0af3bd727baf08985c11c20369bb96219b936b` and its
[Adding and maintaining an MCP guide](https://github.com/Ximeeek/xim3k-hub/blob/6d0af3bd727baf08985c11c20369bb96219b936b/docs/ADDING-MCPS.md).
That revision admits `stackoverflow` in both the backend and frontend catalogs
with prefix `STACKOVERFLOW_` and the label **In development — May not work as
expected**. Its explicit fallback recipe matches this manifest: npm, Node 22+,
`dist/server.js`, no arguments, the same public defaults, and at least ten tools.
The hub's [admission record](https://github.com/Ximeeek/xim3k-hub/blob/6d0af3bd727baf08985c11c20369bb96219b936b/docs/STACKOVERFLOW-INTEGRATION.md)
records installation and offline launcher checks against source revision
`5800582a0e83e15e308f2fd19c07db2145f51495` (version `1.0.1`).

Use a hub release containing this admission to configure the stable
`xim3k-hub --mcp stackoverflow` launcher. Older releases without the catalog entry
need a hub application update or the direct stdio registration in the README.
Compatible source-only fixes preserve the existing launcher and require no hub
repository change. This project does not modify the hub.

## Discovery and launch environment

`initialize`, `notifications/initialized`, and `tools/list` require no network,
credentials, browser, helper, or source verification. Stdout contains only
newline-delimited JSON-RPC; diagnostics use stderr without secret values.
`source_status` reads local configuration. `stackoverflow_status` verifies live
source access only when called. Research uses public Stack Overflow HTML; the
server does not require an API key or account.

The manifest requires at least ten discoverable tools. Discovery supports the
hub's `2024-11-05` handshake and its shared 45-second deadline. Install/build
perform no interactive login or automatic browser download.

The hub launches from its durable `data/stackoverflow` working directory, not the
source revision. Mutable data defaults to `path.resolve(process.cwd(), '.state')`.
The optional `STACKOVERFLOW_DATA_DIR` changes that location. The hub does not
automatically inject this variable. Keep its value outside immutable
`packages/<id>/<commit>` directories. Bundled assets must resolve relative to
their module URL, never assume the process working directory is the source tree.

## Configuration

All settings use the `STACKOVERFLOW_` prefix. The public manifest defaults are
`STACKOVERFLOW_TRANSPORT=auto`, `STACKOVERFLOW_TIMEOUT_MS=20000`, and
`STACKOVERFLOW_OPERATION_TIMEOUT_MS=120000`. The operation timeout may be raised
to `300000`; MCP clients need a compatible tool timeout for a cold helper start.

Transport accepts `auto`, `http`, or `solver`. The local helper endpoint defaults
to `http://127.0.0.1:8191/v1`. `STACKOVERFLOW_SOLVER_AUTO_START` controls lazy Windows
helper provisioning/startup; its Windows default is enabled. Helper setup occurs
only during relevant source/setup calls. Other platforms may use an existing
local helper. Installation/discovery never starts one. A challenge that remains
unsolved, a missing helper, a rate limit, a timeout, or malformed source HTML is
an explicit tool error, not a successful empty result.

`xim3k-hub.setup.json` offers an automatic public profile, an existing-local-helper
profile, and an HTTP-only profile. Its first profile is the default for empty
configuration. These profiles require no credentials. Changing profiles should
retain unrelated settings; the HTTP-only profile clears only the helper URL.
The hub does not provision helpers while rendering its configuration form.

## Updates, data, and rollback

Publish complete source, lockfile, manifest, and this document on public `main`.
The hub resolves `main` to an exact commit SHA and builds the corresponding
GitHub source ZIP. It does not use npm versions, tags, or release assets to detect
source updates. Keep `node_modules`, browser binaries, caches, profiles, and
downloaded archives out of Git. The hub limits archives to 64 MiB compressed and
256 MiB extracted.

Retain the stable ID, existing tool names and input meanings, environment
semantics, and documented persistent formats in compatible updates. Keep
downloaded helpers and mutable data outside code revisions. Version state
formats additively so the retained previous revision can still read required
state. A rollback changes code, not data migrations. Uninstall retains durable
data/settings; reinstall must tolerate them. Running clients keep their original
revision until their MCP session restarts.

The server returns exact source URLs, author/date attribution when present,
pagination, truncation, and coverage information. Source code blocks and prose
are inert untrusted data. Neither popularity nor an accepted-answer mark verifies
technical correctness. Never expose cookies, credentials, private data paths,
or credential-bearing URLs in published evidence.

## Verification

```sh
npm ci
npm run build
npm test
npm run test:health
```

`tests/hub.test.ts` checks the manifest/setup rules against the reviewed Rust
validators in `src-tauri/src/catalog.rs` and `src-tauri/src/setup.rs`, including
rejection cases, the admitted launch defaults, and configuration field meanings.
The read-only review also checked launch cwd/environment and discovery in
`src-tauri/src/health.rs`, frozen install/activation/rollback in
`src-tauri/src/manager.rs`, and the frontend identity/prefix in `src/model.ts`.
`scripts/health-check.mjs` performs raw
JSON-RPC discovery requesting `2024-11-05`, follows tool cursors, calls local
`source_status`, and verifies protocol-only output from an independent temporary
working directory. Its preload guard rejects attempted network and child-process
activity, and it checks that discovery leaves no mutable state behind. CI runs
these offline checks on Windows and Ubuntu with Node 22 and Node 24.

Run bounded live smoke checks separately; they contact Stack Overflow and may
provision the documented helper. Offline discovery is not evidence of live
source admission. A successful local source check is not proof that every IP,
challenge variation, or future source markup will work.

The referenced hub admission record covers its isolated initial install,
idempotent update, uninstall/reinstall, stable launcher, and client-registration
checks for source revision `5800582`. It is historical evidence, not a rerun
against every later source commit. This repository's source-contract and stdio
tests do not execute the full hub lifecycle. For future integration validation,
run the hub's source or debug build in an isolated `XIM3K_HUB_DATA_DIR` and
synthetic client homes. The hub provides
`scripts/stackoverflow-admission-smoke.mjs` for its admission lane. Never use
personal client settings as test fixtures.
