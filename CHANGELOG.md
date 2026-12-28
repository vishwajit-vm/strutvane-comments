# @strutvane/comments

## 0.1.0

### Minor Changes

- bf3ce2a: First release of `@strutvane/comments`: threaded comments, @mentions and reactions on any record of a `@strutvane/framework` 0.5 app. Comments attach to the tables listed in `config/comments.ts` (subject table + id), with one reply level, edits and soft deletes by the author, and moderation through the `Comment` policy's `moderate`. Reading a thread needs the subject policy's `view`; writing also needs its `comment` ability (deny by default). Bodies are plain text (or a tiny Markdown subset the UI renders as text nodes): HTML is never stored or produced. @mentions resolve only to users the author may see, are stored as ids, and notify through the framework's notifications plus a `comments.mentioned` domain event. Reactions come from a small closed set, one per user per comment. Every write is rate-limited per actor, everything is tenant-scoped (row-level security on PostgreSQL), and `node strut install:comments` writes the config, the moderation policy, the migration, the env keys and the provider.
