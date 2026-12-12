# CLAUDE.md: Strutvane Comments (`@strutvane/comments`)

Project memory for Claude Code in this repository. Keep it short, accurate and current.

## Ecosystem memory (shared by every Strutvane repo)

@.claude/ECOSYSTEM.md

## What this repo is

Threaded comments, @mentions and reactions on any record of a Strutvane app (catalogue item 22). Comments attach to the tables listed in `config/comments.ts` by subject table + id; a JSON API under `/api/comments` reads and writes them, authorized through the subject model's policy (`view`, `comment`) and the `Comment` policy (`moderate`). An **add-on**: depends only on `@strutvane/framework` (peer + dev, `^0.4.0`) through its public subpaths, never on another add-on. Design: `RFC.md` (to be ported to the hub).

## Status

- 0.1 in development on `feat/comments-0.1` (version `0.0.0` + a minor changeset → `0.1.0`). Not on npm. See `NEXT.md` and `RELEASE-READINESS.md`.
- Not yet a target in strutvane-tooling's `manifest.json`: the synced files were copied verbatim from tooling `origin/main` `canonical/` (library profile).

## Commands

- `npm run ci`: Biome → tsc → Vitest with coverage (90/90/85/90) → tsdown. No Docker: SQLite (`node:sqlite`) and PGlite run in process; migrations replay through the framework's real sandbox.

## Boundaries (non-negotiable)

- Connections used: container tokens, domain events, HTTP routes (`app.addRoutes`), the installer. See RFC §8.
