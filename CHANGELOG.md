# @strutvane/comments

## 0.1.4

### Patch Changes

- f21913c: Accepts @strutvane/framework 0.8: the peer range and `strutvane.compat` add `^0.8.0` (now `^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0`), so the package installs next to framework 0.8.0 and the 0.8 CLI loads it. The lower bound is unchanged.

## 0.1.3

### Patch Changes

- aca8b20: Accepts @strutvane/framework 0.7: the peer range and `strutvane.compat` become `^0.5.0 || ^0.6.0 || ^0.7.0`, so the package installs next to framework 0.7.0 and the 0.7 CLI loads it. The lower bound is unchanged.

## 0.1.2

### Patch Changes

- 915232c: Accepts `@strutvane/framework` 0.6. The peer range and `strutvane.compat` are now `^0.5.0 || ^0.6.0`, so the package installs next to framework 0.6 and the 0.6 CLI loads it (the CLI refuses a package whose compat range does not accept its version). No code change: framework 0.5 keeps working as before.

## 0.1.1

### Patch Changes

- 832eef2: Teams apps: the installer now recognises the JSON-style `config/tenancy.ts` that create-strutvane writes (`"enabled": true`), so `comments` and `comment_reactions` get the tenant column (and row-level security on PostgreSQL). 0.1.0 missed it and wrote tables without one, and the ORM refused every statement on them inside a team (`tenant_scope_missing`, answered as `503 comments_unavailable`) (#10).
  
  If you installed 0.1.0 in a teams app, the tables have no tenant column and are empty, because no comment could be created. Add a migration that drops them, and create them again the way the fixed installer writes them, with `t.tenant('<your tenant column>')`. Or, on a fresh database, delete the old migration and run `node strut add comments` again.

## 0.1.0

### Minor Changes

- bf3ce2a: First release of `@strutvane/comments`: threaded comments, @mentions and reactions on any record of a `@strutvane/framework` 0.5 app. Comments attach to the tables listed in `config/comments.ts` (subject table + id), with one reply level, edits and soft deletes by the author, and moderation through the `Comment` policy's `moderate`. Reading a thread needs the subject policy's `view`; writing also needs its `comment` ability (deny by default). Bodies are plain text (or a tiny Markdown subset the UI renders as text nodes): HTML is never stored or produced. @mentions resolve only to users the author may see, are stored as ids, and notify through the framework's notifications plus a `comments.mentioned` domain event. Reactions come from a small closed set, one per user per comment. Every write is rate-limited per actor, everything is tenant-scoped (row-level security on PostgreSQL), and `node strut install:comments` writes the config, the moderation policy, the migration, the env keys and the provider.
