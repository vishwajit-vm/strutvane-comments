# NEXT: `feat/comments-0.1`

Branch: `feat/comments-0.1` (from `origin/main`, which held only README and LICENSE). No PR, no merge, no release yet.

## Done
- Scaffold: synced files copied verbatim from strutvane-tooling `origin/main` `canonical/` (library profile), package.json, changeset, CLAUDE.md, RELEASE-READINESS.md.
- RFC.md: design, decisions (comment ability required, one reply level, mentions as `<@id>` tokens resolved through the user policy, pointer-only notifications, text-only bodies with a token parser), framework gaps (§10), threat model (§13).
- Source: settings, body checks, token parser, store, service, mention resolution and delivery (framework notifications + `comments.mentioned` event), per-actor limiter, HTTP API (`app.addRoutes`, `api` group), provider, installer.
- Tests (SQLite + PGlite, RLS as a non-owner role, attack-style suites, fuzzed parsers, type tests), README.
- Security review (security-reviewer agent) on 836355f: 0 critical, 1 conditional high, 2 medium, 3 low, info items. All fixed in cfd7ada with regression tests (re-review: closed; its two info notes handled in the follow-up commit) except the low on reused natural keys, which is documented (RFC §3, §10 gap 5); see the final report.

## Results (agent-reported, not yet re-run by the coordinator)
- `npm run ci` 3x green at 836355f (140 tests), at cfd7ada (152 tests) and after the follow-up commit (152 tests; statements 98.2, branches 92.2–92.3, functions 99.4, lines 99.2).
- `check-code-rules`, `check-deps`, `check-package` pass locally.

## How to verify
- `npm ci` then `npm run ci` (3x green before any PR).

## Not done / follow-ups
- No MySQL / server-Postgres runs (no Docker used); the ORM and migrations are the framework's own, covered there.
- Add a `strutvane-comments` target to strutvane-tooling `manifest.json`.
- Port RFC.md to the hub; add docs/17 rows (`CommentsToken`, `MentionResolverToken`, `SubjectResolverToken`, `comments.mentioned`).
- UI (a Comments detail tab after ui's U2 registry), mention autocomplete, edit history, resolve/unresolve, cleanup on hard delete (F19 or the model's hard-delete event).
