# AGENTS.md

Guide for coding agents working on this repository. Every rule below already lives in the linked
document; follow the source when they differ.

## Layout
- `apps/server` — Fastify 5, Hocuspocus/Yjs collaboration, Drizzle 0.45 + Postgres 16, MCP server (`src/mcp.ts`, `src/mcpTools/`).
- `apps/web` — React 19 + BlockNote editor (PWA).
- `apps/cli` — `inklingctl`.
- `packages/shared` — zod schemas and DTOs shared by server and web.
- `docs/` — API contract (`API.md`, the source of truth for routes), operations, ADRs (`docs/adr/`).

## Commands ([CONTRIBUTING.md](CONTRIBUTING.md))
```bash
pnpm install            # frozen lockfile; never change dependencies casually
pnpm db:up              # Postgres 16 in Docker on localhost:55432
pnpm dev                # server :3001 + web :5173
pnpm test               # unit tests, all packages ([db] suites skip without DATABASE_URL)
pnpm test:db            # server tests incl. [db] suites; needs a migrated throwaway DATABASE_URL
pnpm -r typecheck
pnpm check:pins         # editor dependency pins
pnpm db:generate        # after editing apps/server/src/db/schema.ts
```
CI (`.github/workflows/ci.yml`, Node 22) runs check:pins, typecheck, tests, both builds, then
migrations + `pnpm test:db` against Postgres 16, then a Docker build.

## Hard rules
- **Editor pins**: `@blocknote/*` is pinned to 0.51.4 (server and web), patched via
  `patches/@blocknote__core@0.51.4.patch`; `prosemirror-view` is forced to one version (1.42.4) by a
  pnpm override. Do not bump them outside the upgrade procedure in CONTRIBUTING.md.
- **Dependencies**: no new dependency for something the platform or an existing dependency does;
  lockfile changes only together with a `package.json` change ([ADR 0882](docs/adr/0882-dependency-policy.md)).
- **Transactions**: inside `db.transaction` every query uses `tx`, also in the helpers called from it (give them an
  `exec` parameter); never await another server or a password hash there. Work that only reads uses `readTransaction`. `db/txGuard.ts` watches this when the server
  runs from its sources: a test file that does it prints `[tx-guard] …` and fails ([ADR 2930](docs/adr/2930-a-transaction-never-asks-the-pool-for-a-second-connection.md)).
- **Migrations**: edit `schema.ts`, run `pnpm db:generate`, commit SQL + `meta/`. Migrations run in a
  transaction at boot: no `CREATE INDEX CONCURRENTLY`, `VACUUM` or `REINDEX`. Never run
  `drizzle-kit push` against production — it drops hand-written indexes ([KNOWN-ISSUES](docs/KNOWN-ISSUES.md)).
- **Tests**: `node:test` via tsx, `*.test.ts` next to the code; database suites are named `[db] …`,
  use `{ skip: !process.env.DATABASE_URL }` and import `./db` lazily ([ADR 0880](docs/adr/0880-test-strategy-node-test-tsx.md)).
  Use a throwaway database; tests do not clean up.
- **Permissions**: page access = workspace membership + `visibleTo` (private pages are the author's
  only) + live page + live workspace (`pageDto.ts`, `workspaceLive.ts`, `helpers.ts requireMembership`).
  Guests (accounts with `page_grants` rows in a workspace they are not a member of, [ADR 1250–1253](docs/adr/1252-guest-visibility-at-the-permission-boundary.md))
  are refused by `requireMembership` unless a route opts in with `{ guests: true }`; their visibility is the guest
  scope that `visibleTo`/`pageInRangeSql` add (`pageGrants.ts`). A route opened to guests needs a line in
  `guests.db.test.ts`. Levels (`page_grants`) are intersected with lock bits in `editLock.ts`.
  The condition itself is written only in `sight.ts` ([ADR 3010](docs/adr/3010-who-may-see-a-page-is-said-in-one-place.md)): raw SQL uses
  `seesPageSql`, `seesLogSql` or, for what goes to nobody in particular, `openToAllSql`. `sight.test.ts` fails otherwise.
  Pages only some roles see ([ADR 3012–3016](docs/adr/3012-roles-and-pages-only-some-roles-see.md)) have `pages.scope = 'limited'`, kept by triggers: never compare
  scope with `'shared'`. What acts on a whole tree calls `assertNothingHiddenBelow`, what copies pages `copyLimits`, what changes who sees something `bumpAcl`.
- **Request limit** ([ADR 2660](docs/adr/2660-requests-count-against-the-person-not-the-address.md)): code that turns a
  credential into a user calls `credentialChecked` / `credentialRefused` (`requestLimit.ts`); a route with its own
  `config.rateLimit` and no sign-in needs `addressKey` (`rateLimitByAddress.test.ts`).
- **Derived indexes** (`page_texts`, `page_links`, `page_tags`, `page_tasks`, `page_chunks`) are
  rebuilt from `page_docs`; a new writer of documents must reindex ([ADR 0750](docs/adr/0750-collab-store-path-db-side-snapshot-debounced-diffed-indexing.md), [ADR 0926](docs/adr/0926-section-index-and-stable-anchors.md)).
- **ADRs** for decisions with real alternatives: `docs/adr/NNNN-title.md`, next free number in the
  area block, listed in `docs/adr/README.md`.
- **Performance changes** must add a row to [docs/PERFORMANCE.md](docs/PERFORMANCE.md) with
  before/after numbers and the method (data size, conditions, tool), including measured-and-rejected ones.
- **Security reports** go through [SECURITY.md](SECURITY.md), never issues.

## MCP server
- Tools call the REST routes through `call()` (`app.inject` as the token's user) so permissions equal
  the web app; read tools use `GET` routes; write tools use `wrapWrite` (read-only tokens,
  [ADR 0935](docs/adr/0935-oauth-read-write-scopes.md)).
- Tool output is compact text, deterministic for the same input and documents
  ([ADR 0937](docs/adr/0937-prompt-cache-friendly-deterministic-tool-output.md)); errors say what to do next
  ([ADR 0929](docs/adr/0929-agent-facing-instructions-errors-and-repo-guides.md)).
- Large pages ([ADR 1040–1043](docs/adr/1043-large-page-hint-for-agents.md)): page-level tools print a fixed
  `large page: …` line for pages with ≥ 1 MiB of state or ≥ 50k indexed tokens. Outline/section reads answer from
  `page_chunks` only while the docIndexer's freshness record matches the stored or unchanged live state
  (`context/sectionSource.ts`); a new writer of `page_docs` must go through the store hook (or call
  `forgetDocIndex`) so that record stays truthful. Agent loops that keep a log should write child pages;
  `split_page` and the per-page "New entries" rotation do it for existing logs ([ADR 1140–1142](docs/adr/1140-split-a-page-at-its-headings.md)).
- Agent usage guide: [docs/MCP.md](docs/MCP.md).
- **Edit lock** ([ADR 0970](docs/adr/0970-subtree-edit-lock.md), [0971](docs/adr/0971-lock-evaluation-order-people-and-agents.md)):
  every new write path must call `assertCan`/`assertPageEditable` (`editLock.ts`) after the membership check, and
  anything that creates under a parent goes through `assertPlacement` (its `userId` is required for that reason).
  Comments check the COMMENT bit (`assertPageCommentable`). Lock changes are browser-only.
  Lock chains, agent blocks and "has instructions" are cached per workspace access version
  ([ADR 1071](docs/adr/1071-workspace-access-version-and-write-gate.md)): any new code that changes `edit_locked`,
  `page_access_overrides`, `page_grants`, `agent_instructions`, `workspace_agent_blocks`, `pages.owner_id`, `pages.parent_id` or a
  member's role must call `bumpAcl(tx, workspaceId)` in its transaction, before touching page rows.
- **AI access** ([ADR 2760](docs/adr/2760-what-ai-connections-may-do-on-a-page.md), [2761](docs/adr/2761-pages-hidden-from-ai-do-not-exist-for-it.md)):
  a person can hide a page from every bearer request. Any SQL that reads pages, or rows that belong to a page, goes through
  `visibleTo` or `pageInRangeSql`; rows of another table that carry a page id and are read without either need
  `aiVisibleOr(pageIdColumn)` (`aiScope.ts`). A new route or MCP tool has to be added to `aiAccessLeaks.db.test.ts`, which
  fails until it is. Anything that acts on a page with all that is under it calls `assertNothingHiddenBelow`, and a write
  that only adds passes `append: true`. New code that changes `page_role_access` calls `bumpAcl` as above.
- **Agent instructions** ([ADR 0975](docs/adr/0975-agent-instruction-pages.md)): designated pages must stay locked;
  `get_instructions` and the `applies:` line are the only way rules reach agents.
- **Untrusted content** ([ADR 0976](docs/adr/0976-data-instruction-boundary-in-mcp-output.md), [0977](docs/adr/0977-injection-signals-and-taint-record.md)):
  member-written text in a new MCP tool's text output goes through `wrapUntrusted`/`cleanText`
  (`mcpTools/trust.ts`); injection heuristics are computed at indexing time for sections and, for text a tool
  returns from outside `page_chunks` (attachments, PDF text), when it is returned (`scanInjection` +
  `recordFlaggedFile`, [ADR 2046](docs/adr/2046-read-file-text-by-extension-and-read-time-scan.md)). A new tool
  (or resource) that hands page content to an agent passes `read: true` to `loadAgentContext`, or runs through
  read_page as MCP resources do, so the taint record sees it ([ADR 2040](docs/adr/2040-suggest-only-after-flagged-content.md)).
  These are mitigations, not permission checks.
- **Suggest-only connections** ([ADR 2040–2043](docs/adr/2042-suggest-only-window-and-releases.md)): a bearer
  connection that read flagged content may write only through the routes in `OPEN_WHILE_SUGGEST_ONLY`
  (`agentTaint.ts`) and the section/body writes that `suggestionMode` turns into suggestions. New write routes are
  refused for it through `requireMembership` (`guardWriteRoute`) and `assertCan`; add a route to the open list only
  if it changes no page content, and keep `agentTaint.db.test.ts`'s route sweep green.
- **Tool profiles** ([ADR 2000](docs/adr/2000-tool-profiles-core-and-full-in-the-mcp-url.md)): every new tool goes
  into exactly one of `CORE_TOOLS` or `HIDDEN_GROUPS` (`mcpTools/profiles.ts`; `toolProfiles.test.ts` fails
  otherwise). Hidden tools run through `more_tools` on the same tools/call handler, so they need nothing extra.
