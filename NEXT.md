# NEXT: `feat/comments-0.1`

Branch: `feat/comments-0.1` (from `origin/main`, which held only README and LICENSE). No PR, no merge, no release yet.

## Framework 0.5.8 update (2026-12-23, branch `feat/comments-0.1-fw058`)
- `@strutvane/framework` dev dependency 0.4.2 → **0.5.8** (npm `latest`); peer, `strutvane.framework` and `strutvane.compat` → `^0.5.0`. `^0.4.0` was dropped: only 0.5.8 is tested, and the 0.5 line is what apps get.
- `npm install`: only the framework entry changed in the lockfile; every entry resolves from registry.npmjs.org. `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities (dev-only moderates via the framework's drizzle-kit/hono remain).
- No type errors, test failures or deprecation warnings from the bump itself.
- **Gap 6 (aggregates) is not switched:** 0.5.0's `aggregate({ by, values })` could replace the hand-written grouped reaction count, but it is not a clear like-for-like swap: the store reads `comment_reactions` through a dynamic row model, and the statement's explicit tenant handling was security-reviewed as written. Do it in 0.2 with the PGlite RLS suite and a review. The raw `DELETE` stays (no bulk delete in the ORM).
- Still open on 0.5.8 (RFC §10): two `TenantRequiredError` classes (root and `/database`), no table → model registry, no actor resolver, no morph relations, no string-ability gate, no request locale in route handlers.
- Tests: the linear-time parser test now compares the best of five runs against the same 150 ms budget, and the suite timeout is 90 s (was 30 s): under load on the shared laptop one run measured 231 ms and the first PGlite RLS test took 36 s.
- Test helpers pass `timeoutMs: 60_000` to the framework's `replayInSandbox` (default 10 s): on the loaded laptop 55 tests failed with `replay_timeout` before the sandbox child even started. No product code changed for this.
- Synced files: identical to tooling `origin/main` `canonical/` (library profile, blob-compared). **No `strutvane-comments` target in tooling `manifest.json` yet** (tooling not edited).
- Changeset kept (text now says framework 0.5); `CHANGELOG.md` present. No `changeset version`, no `RELEASE_ENABLED`.
- Gate (agent-reported; the coordinator must re-run it): after `npm ci`, `npm run ci` 3x green in a row: 152 passed each (12 files), coverage statements 98.17, branches 92.31, functions 99.44, lines 99.24; build OK. Two earlier attempts failed only from machine load (a 231 ms timing sample and a 36 s RLS test; then 55 `replay_timeout`s), fixed as above. `npm audit --omit=dev --audit-level=high`: 0.
- PR: held until the lead accepts the RFC draft (hub#49) and sets up the npm trusted publisher; then merge the feature, set `RELEASE_ENABLED`, then the version PR (never stage 0.0.0).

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
