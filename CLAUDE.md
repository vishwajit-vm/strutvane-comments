# CLAUDE.md: Strutvane Comments (`@strutvane/comments`)

Project memory for Claude Code in this repository. Keep it short, accurate and current.

## Ecosystem memory (shared by every Strutvane repo)

@.claude/ECOSYSTEM.md

## What this repo is

Threaded comments, @mentions and reactions on any record of a Strutvane app (catalogue item 22). Comments attach to the tables listed in `config/comments.ts` by subject table + id; a JSON API under `/api/comments` reads and writes them, authorized through the subject model's policy (`view`, `comment`) and the `Comment` policy (`moderate`). An **add-on**: depends only on `@strutvane/framework` (peer + dev, `^0.5.0`; dev pinned to 0.5.8) through its public subpaths, never on another add-on. Design: `RFC.md` (to be ported to the hub).

## Status

- 0.1 in development on `feat/comments-0.1` (version `0.0.0` + a minor changeset → `0.1.0`). Not on npm. See `NEXT.md` and `RELEASE-READINESS.md`.
- Not yet a target in strutvane-tooling's `manifest.json`: the synced files were copied verbatim from tooling `origin/main` `canonical/` (library profile).

## Code map

| Path | What |
|---|---|
| `src/settings.ts` | `config/comments.ts` validation (unknown keys refused, null-prototype subjects) |
| `src/names.ts` | Name rules, the closed reaction set, model naming |
| `src/body.ts` | Body checks on write (control, bidi, surrogates, limits) and `<@id>` tokens |
| `src/markdown.ts` | `parseCommentBody`: the token rendering contract (no HTML), `safeHref` |
| `src/store.ts` | `comments` / `comment_reactions` through the ORM; two `unsafeRaw` statements with an explicit tenant |
| `src/service.ts` | Every operation with its checks (subject `view` / `comment`, `Comment.moderate`, ownership) |
| `src/mentions.ts`, `src/notify.ts` | Mention resolution (user policy) and delivery (event + notification, pointers only) |
| `src/limiter.ts` | Per-actor limits on `RateLimitStoreToken` |
| `src/http/*` | Strict body reader, handlers, RFC 9457 responses with HTML-inert JSON |
| `src/provider.ts` | Routes (`api` group), bindings |
| `src/installer.ts`, `src/install/*` | `node strut install:comments` |

## Commands

- `npm run ci`: Biome → tsc → Vitest with coverage (90/90/85/90) → tsdown. No Docker: SQLite (`node:sqlite`) and PGlite run in process; migrations replay through the framework's real sandbox.

## Gotchas

- Every operation resolves the subject first; anything hidden or missing is the same 404 (`comments_not_found`). Keep it that way when adding endpoints.
- Bodies are text, never HTML: never add a server-side renderer; the UI renders `parseCommentBody` tokens.
- Mention misses are silent by design (no user enumeration); notifications carry pointers only.
- Time columns are `posted_at` / `edited_at` / `removed_at` (epoch ms): `deleted_at` / `created_at` would switch on the ORM's soft-delete and timestamp handling.
- Never log database error messages (they can quote data): names and codes only.

## Boundaries (non-negotiable)

- Connections used: container tokens (`PolicyRegistryToken`, `EventBusToken`, `LoggerToken`, `ClockToken`, `RateLimitStoreToken`, `NotificationManagerToken`, `NotificationsConfigToken`; provides `CommentsToken`, `MentionResolverToken`), domain events (`comments.mentioned`), HTTP routes (`app.addRoutes`), the installer. See RFC §12.
