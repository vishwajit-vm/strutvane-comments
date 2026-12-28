# RFC (draft): `@strutvane/comments` 0.1, threaded comments, mentions and reactions on any record

- **Status:** Draft, written with the 0.1 implementation (branch `feat/comments-0.1`). The coordinator ports it to the hub as the next free RFC number.
- **Created:** 2026-12-13
- **Affects:** new add-on `@strutvane/comments` only. No framework change; the framework gaps it found are listed in §10.
- **Blueprint:** hub package checklist item 22 ("threaded comments, mentions and reactions on any record"), `docs/research/2026-11-14-package-catalogue-v2.md` §22 (security bullets) and §2.2 (F5, F6, F12, F19, F20), `docs/18-v2-blueprint.md` phase 4.
- **Related:** ADR-0007 (tenancy and RLS), ADR-0008 (only a literal `true` allows), ADR-0022 (logging), RFC-0003 (problems and messages), integration map §2–5, `@strutvane/activity-log` RFC (the same "any record" pattern).

## 1. Summary

Comments on the records of an app (deals, tickets, invoices), the way people expect from GitHub or Linear: a thread under the record, replies, `@mentions` that notify, and a handful of reactions. An app lists the tables that take comments; a JSON API under `/api/comments/{table}/{id}` reads and writes them; the app's own policies decide who may read, write and moderate.

```ts
// config/comments.ts (written by the installer)
subjects: { invoices: {}, tickets: { model: 'SupportTicket' } }
```

```ts
// app/policies/invoice.policy.ts (the app's): view decides reading, comment decides writing
view(user, invoice) { return sameTeam(user, invoice) }
comment(user, invoice) { return this.view(user, invoice) && !user.roles.includes('auditor') }
```

```text
GET    /api/comments/invoices/42                           → { data: [ { id, parent_id, author, body, mentions, reactions, … } ], next_cursor, permissions }
POST   /api/comments/invoices/42           { "body": "Approved, thanks <@7>", "parent_id": "12" }
PATCH  /api/comments/invoices/42/13        { "body": "…" }
DELETE /api/comments/invoices/42/13
PUT    /api/comments/invoices/42/13/reaction  { "reaction": "thumbs_up" }
DELETE /api/comments/invoices/42/13/reaction
```

The defaults are the ones that keep a comment box from becoming the weakest page of the app: **deny by default** (no policy method, no access), **no enumeration** (a record you can't see is the same 404 as one that doesn't exist, and a mention you may not make looks exactly like one of a user who doesn't exist), **tenant-scoped** (ORM scope plus RLS), **text only** (HTML is never stored, never produced, and the UI renders a tiny Markdown subset as text nodes), **bounded** (body size, mentions, rate limits per actor) and **one reply level** by construction.

## 2. Scope of 0.1

| In | How |
|---|---|
| comments on the tables listed in `config/comments.ts` (subject table + id) | §3 |
| one reply level (replying to a reply joins the same thread) | §4 |
| edit and soft delete by the author; delete by a moderator | §5 |
| `@mentions` (`<@id>` tokens), resolved through the app's user policy, stored as ids | §6 |
| mention notifications through the framework's notifications (0.4.2 has them), plus a `comments.mentioned` domain event | §6 |
| reactions: a closed set of eight names, one per user per comment | §7 |
| the JSON API, tenant-scoped, deny by default, rate-limited per actor | §8 |
| plain text and a tiny Markdown subset, parsed into tokens by an exported, fuzzed parser | §9 |
| installer | §11 |

**Not in 0.1:** the UI (a Comments detail tab needs ui's detail-tab registry U2); mention autocomplete (it needs a user-search seam that respects policies; the UI uses the app's own users API meanwhile); edit history (an edit replaces the body and sets `edited_at`; an app that wants the old text lists `comments` in `config/activity.ts`, see §5); resolve/unresolve; attachments; live updates (F9 `Broadcaster`); a per-subject comment cap; cascade or pruning when a subject is hard-deleted (F19); comments on global tables shared across tenants (§8, tenancy).

## 3. Subjects: what can be commented on

A subject is a row of a table listed under `subjects` in `config/comments.ts`. Each entry may name the policy's model (`model`, default the singular PascalCase of the table, `invoices` → `Invoice`, the way the framework names models). Everything else is refused, so a client can't comment on `users` or on the comments table itself (`comments` and `comment_reactions` are refused as subjects by the settings).

**Loading the app's way.** A policy is written against the app's model class, whose global scopes, accessors and casts it may rely on (`view(user) { return user !== null }` is only safe when the class's `published` scope already hides drafts). A generic `Model(table)` has none of that, and the framework has no table → class registry (§10, gap 1). So the subject is loaded with the **app's own class**, through `SubjectResolverToken`, which the app binds in a provider's `register()` with `modelResolver({ invoices: Invoice, users: User })`. A table whose model has no global scopes or accessors its policy relies on may opt into plain rows instead (`subjects.<table>.plainRows: true`). A subject with neither **stops the boot**, naming the table: the package never guesses.

The record is loaded in the request's tenant (soft-deleted subjects are not found: a closed record takes no comments and shows none). **The thread is filed under the record's own key** (`record.id`), never under the URL's spelling of it: `/invoices/01`, `/invoices/001` and `/invoices/1` are one record and one thread, as are an upper- and a lower-case UUID. The subject model's **policy** then decides, through the framework's `PolicyRegistry` (explicit registration, else `app/policies/<model>.policy.ts`):

| Action | Abilities on the subject's policy |
|---|---|
| read the thread | `view(user, subject)` |
| post, reply, edit, delete own, react | `view` **and** `comment(user, subject)` |
| delete someone else's comment | `view` and the `Comment` policy's `moderate(user, context)` (§5) |

**Why `comment` is required, not "same as `view`" (the catalogue's default):** a missing policy method denies in the framework (ADR-0008's spirit), and read-only roles (auditors, viewers, clients on a portal) usually may see a record without speaking on it. Granting it is one line (`comment(user, invoice) { return this.view(user, invoice) }`), and the installer prints it.

Every failure before the thread is known (an unlisted table, a malformed id, a missing, trashed or scope-hidden record, another tenant's record, no policy, a policy that says no or throws, a request without a tenant on a tenant table) answers the **same `404 comments_not_found`**: a caller can't tell "not allowed" from "doesn't exist", nor which tables take comments. A reader who may `view` but not `comment` gets `403 comments_forbidden` on writes (they can already see the thread, so that answer reveals nothing). A **global** subject (a table without a tenant column) in a tenancy app is found without a tenant, but its thread lives in a tenant table, so a request without a tenant gets `403 comments_tenant_required` there.

**Keys must never be reused.** Comments stay when a subject is hard-deleted (§10, gap 5). Auto-increment and UUID keys are never reused, but natural keys are (`countries/US`, a slug): a record recreated with an old key would show the old discussion. Only list tables whose keys are never reused, until hard-delete cleanup lands.

## 4. Threads: one reply level

`parent_id` is optional. When given, it must name a live (not deleted) comment **on the same subject** in the same tenant; when that comment is itself a reply, the new comment joins the same thread (its `parent_id` becomes the thread's root). So the depth is 1 **by construction**, whatever a client sends: no recursion when reading, no unbounded nesting attack, and a UI shows exactly two levels (GitHub's and Slack's model).

The list is **flat, in insertion order** (id ascending), with `parent_id` on each reply, and cursor-paged (`limit` 1–100, default 50). Because a reply's id is always greater than its root's, a root always comes on the same page as, or an earlier page than, its replies: the UI groups them without extra requests.

## 5. Editing, deleting and moderation

- **Edit:** only the author (same actor type and id), with `view` and `comment` still granted at the time of the edit (revoked access can't keep editing). The body is replaced, mentions are re-resolved, `edited_at` is set; only users mentioned for the first time are notified. A deleted comment can't be edited.
- **Delete (soft):** by the author (with `view` + `comment`) or by a moderator (with `view` + `moderate`). The row stays, so the thread keeps its shape (replies stay under their root), but its **body and mentions are erased** (deleted text must not linger in the table) and its reactions are removed; the API shows `{ deleted: true, body: null }` and who removed it (`author` or `moderator`). Deleting twice is a no-op (`204`).
- **Moderation** is a policy too, so it works with or without `@strutvane/auth`: the policy target `Comment` (`app/policies/comment.policy.ts`, written by the installer, denies everyone until the app says who), method `moderate(user, context)` with `context = { subjectType, subjectId, subject }`. The thread's answer includes `permissions: { comment, moderate }` so a UI can show the right buttons.
- **Audit trail:** the ORM emits `comment.created`, `comment.updated` and `comment.deleted`-style model events for every write the package makes (through `save()`), so an app that wants edit and delete history lists `comments` in `@strutvane/activity-log`'s `config/activity.ts`; the two packages meet only through domain events (integration map §5), never imports.

## 6. Mentions

**Syntax:** a mention is a `<@id>` token in the body (Slack's shape; `id` matches `[A-Za-z0-9_.:@-]{1,128}`), so the text stays plain and a mention survives copy and paste. The UI inserts the token from its own user picker.

**Resolution (the enumeration guard):** on every create and edit, the distinct ids in the body (at most `mentions.max`, default 10; more is a `422`) are resolved by a `MentionResolver`:

- the default resolver loads each id the app's way (the users table through `SubjectResolverToken`, or plain rows with `mentions.plainRows: true`; with neither, nobody can be mentioned and the boot says so) and asks the user model's policy (`mentions.model`, default `User`) for `mentions.ability` (default `view`) **with the author as the user**. Only a literal `true` keeps the id, and only when the loaded record's key is the id the token named. The skeleton's `UserPolicy.view` lets people see only themselves, so by default **nobody else can be mentioned** until the app widens it (for example to members of the same team) or sets `ability: 'mention'` and writes a `mention` method, scoped to the team as well (a permissive one would let anyone mention any user of the platform);
- an app or a package may bind `MentionResolverToken` with its own resolver (directory services, team membership).

Ids that don't resolve are **silently dropped**: the comment is saved, the token stays as plain text, and `mentions` in the answer lists only resolved ids. A missing user, a user of another team and a user the author may not see all look exactly the same, so mentions can't be used to probe the user table. The resolver's work per comment is bounded by `mentions.max`.

**Delivery:** after the comment is committed, for the ids mentioned for the first time on that comment:

1. a `comments.mentioned` domain event on `EventBusToken` (`{ commentId, subjectType, subjectId, author, userIds }`, with the tenant), for apps and packages that react (integration map §5);
2. when `notifications.mentions` is on (default), the framework's notifications (0.4.2 has them: `NotificationManagerToken`) send the `comment-mentioned` notification over `notifications.via` (default `['database']`, the in-app bell) to each user as `{ type: <bell user type>, id }`. Its data is **pointers only**, never the body: `{ comment_id, subject_type, subject_id, author_type, author_id }` (no link: the package doesn't know the UI's URLs), because the package can't evaluate the subject policy for the mentioned user (§10, gap 3). Reading the comment still needs `view` on the subject. A type rate limit (20 per user per hour) caps mention spam; once 50 people were told about one comment, its edits tell nobody else; and a failed delivery is logged (codes only) and never fails the comment.

The default resolver runs the user policy only for ids that exist, so a policy doing slow work could, in principle, show existence by timing; writes are rate-limited per actor, which keeps such a probe slow and noisy. Apps with an expensive user policy can bind their own resolver.

The author is never notified about mentioning themselves.

## 7. Reactions

A closed set of eight names (GitHub's): `thumbs_up`, `thumbs_down`, `laugh`, `hooray`, `confused`, `heart`, `rocket`, `eyes`. Names, not emoji code points: nothing for Unicode tricks to hide in, and the UI owns the glyphs. **One reaction per user per comment** (a unique index on `comment_id` + user): `PUT …/reaction { "reaction": "heart" }` sets or replaces yours (idempotent; a lost insert race becomes an update), `DELETE …/reaction` removes it. Reacting needs `view` + `comment`, on a live comment. The thread shows counts per name and your own reaction; counts come from one grouped query per page.

## 8. The HTTP API: authorization, tenancy, limits

Routes are added with `app.addRoutes(…, { prefix: path, group: 'api' })` (path default `/api/comments`, configurable), so they get the app's API middleware: **CSRF** for unsafe methods with a session cookie and `throttle:api`.

| Request | Needs | Answer |
|---|---|---|
| `GET {path}/{table}/{id}?cursor=&limit=` | signed in, `view` | `200 { data, next_cursor, permissions }` |
| `POST {path}/{table}/{id}` `{ body, parent_id?, format? }` | `view` + `comment` | `201 { data }` |
| `PATCH {path}/{table}/{id}/{comment}` `{ body, format? }` | author, `view` + `comment` | `200 { data }` |
| `DELETE {path}/{table}/{id}/{comment}` | author with `view` + `comment`, or `view` + `moderate` | `204` |
| `PUT {path}/{table}/{id}/{comment}/reaction` `{ reaction }` | `view` + `comment` | `200 { data }` |
| `DELETE {path}/{table}/{id}/{comment}/reaction` | `view` + `comment` | `200 { data }` |

- **Order of checks:** signed in (`401 comments_unauthenticated`) → rate limit (writes only, `429 comments_rate_limited` with `Retry-After`) → body (`415`, `413`, `422`) → subject and policies (`404`, `403`) → the comment (`404` when it isn't on this subject in this tenant) → the write. The limit comes before any database work, so a flood of invalid or unauthorized requests costs a counter, not queries.
- **Rate limits per actor**, on the framework's `RateLimitStoreToken` store (shared across servers when the app binds a shared store, the same counters `throttle` uses): `rateLimits.writes` (default 30 per minute: create, edit, delete) and `rateLimits.reactions` (default 60 per minute). The key is the actor's type and id, never the tenant, the subject or the address, so switching teams, records or IPs doesn't reset it, and the counter is incremented before the check (a parallel burst can't all pass).
- **Request bodies** are read by the package with a hard cap (`maxBodyBytes`, default 32 KiB; `Content-Length` checked first, then counted while streaming), must be `application/json`, and are parsed strictly: an object with only the documented members (anything else, `__proto__` and `constructor` included, is a `422` naming the member), each of the right type. Values never reach SQL except as bound parameters, through the ORM.
- **Tenancy:** in a tenancy app both tables have `t.tenant()`, so the ORM's tenant scope applies to every read and write and, on PostgreSQL, the migration enables the ADR-0007 row-level-security policies (RESTRICTIVE, `FORCE`, `NULLIF(current_setting('app.tenant_id', true), '')::uuid`). The two hand-written statements (the grouped reaction count, and clearing a deleted comment's reactions) name their tenant explicitly and run with the tenant set for the transaction; the tenant column comes from the table itself (the ORM's schema snapshot, the source its tenant scope uses), never from a config key an app may not list, and a tenant column without an active tenant fails closed. A comment on a **global** subject table is filed under the request's tenant: each tenant has its own thread on a shared record, never another tenant's.
- **Responses** are JSON with `Cache-Control: no-store`, `nosniff` and a `default-src 'none'` CSP; `<`, `>` and `&` are written as `<`, `>`, `&` inside JSON strings, so even a client that pastes a response into HTML can't be handed a tag. Problems are RFC 9457 with lowercase `snake_case` codes and messages from one catalog (`src/messages.ts`, RFC-0003); a `422` carries every issue (`issues`, `fieldErrors`); messages never echo the submitted text.

## 9. Bodies: text only, XSS-safe by design

The body is **stored as the text the author typed** (after the checks below) and served as a JSON string. The package never turns it into HTML, and never stores HTML it produced: there is no sanitizer to get wrong, because there is no HTML.

Checks on write (all `422 comments_validation_failed`, with an issue code):

1. a string, line endings normalized to `\n`, Unicode NFC, trimmed; not empty (`required`);
2. at most `maxLength` characters (default 5,000, at most 20,000; counted in code points, `too_long`) and 500 lines (`too_many_lines`);
3. no control characters except newline and tab, no lone surrogates, no noncharacters, no tag characters (U+E0000–U+E007F, invisible text) (`invalid_characters`), and **no bidirectional override or isolate characters** (U+202A–U+202E, U+2066–U+2069: "Trojan Source" text that shows one thing and says another, `bidi_control`);
4. `format` is `text` (default) or `markdown` (`invalid_format`); it only tells the UI how to render.

**Rendering:** `parseCommentBody(body, { format, mentions })` (exported from the package root, no framework dependency) turns a body into a token tree: paragraphs, line breaks, text, `**strong**`, `_em_`/`*em*`, `` `code` ``, fenced code blocks, links `[label](url)` and mentions. It is the only rendering contract: **a UI renders tokens as text nodes and elements it creates itself, never as HTML** (React's default). Links are kept only for `https:`, `http:`, `mailto:` and app paths (`/invoices/1`, never `//host`); anything else (`javascript:`, `data:`, `vbscript:`, entity or whitespace tricks, credentials in the URL) stays as plain text. A `<@id>` token becomes a mention only when `id` is in the comment's resolved `mentions`. Closing markers are found in constant time from tables built once per body, so the parser runs in linear time with a small constant (about 5 ms for a 20,000-character adversarial body; a parser that searches forward from every unmatched opener takes hundreds of milliseconds there, in every reader's browser). It never throws, and both properties are tested (fuzzing with fast-check, time budgets).

## 10. Framework gaps found (0.4.2; re-checked against 0.5.8)

| # | Gap | Effect on 0.1 | Proposed seam |
|---|---|---|---|
| 1 | No table → model class registry (also activity-log gap 6) | the app binds `SubjectResolverToken` (`modelResolver({ invoices: Invoice })`) so policies see its own class with its global scopes and accessors; plain rows only by explicit opt-in (`plainRows`); otherwise the boot fails | a model registry by table; then the resolver becomes automatic |
| 2 | No polymorphic relations / morph map (catalogue F6) and no model behaviours (F5) | no `invoice.comments()` relation or `hasComments()`; the API addresses subjects by table + id | F5 + F6 |
| 3 | No way to build an `AuthUser` for a user id (an actor resolver) | the package can't ask "may the mentioned user view this record?", so notifications carry pointers only, never the body | an `ActorResolver` token (auth would bind it) |
| 4 | No `t.richText()` and no shared sanitiser (F20) | bodies are text plus a token parser; no HTML at all | F20, if rich text is ever wanted |
| 5 | No prune/retention registry and no cascade on a polymorphic parent (F19) | comments of a hard-deleted subject stay; unreachable while keys are never reused (§3) | F19, or listening to the model's hard-delete event (a 0.2 candidate) |
| 6 | No query aggregates on 0.4.2. **0.5.0 adds them** (RFC-0014: `aggregate({ by, values })`, scoped like `get()`), but the count is not switched yet: the package reads `comment_reactions` through a dynamic row model, the tenant handling of this statement was security-reviewed as written, and the swap needs its own review and RLS tests | reaction counts still use one hand-written grouped `SELECT` with an explicit tenant condition (`unsafeRaw`) | switch to `aggregate()` in 0.2, with the PGlite RLS suite |
| 7 | `tenantColumn()` and the ORM's `TenantRequiredError` are internal / duplicated (also activity-log gaps 7, 8) | tenancy read from `config('tenancy')`; the error matched by name and code | export them |
| 8 | No string-ability gate (also settings gap 7) | moderation is a policy on the target `Comment` | a `Gate.define(name, fn)` equivalent |
| 9 | `defineMessages`/`app.addMessages` exist, but the request locale is not reachable from a route handler without the exception handler | the catalog is English with an override hook in the settings (`messages`) | a `ctx.locale()` / translator on the context |

## 11. Installer

`node strut install:comments [--tenancy | --no-tenancy]`:

1. writes `config/comments.ts` (never overwriting yours) and `app/policies/comment.policy.ts` (a deny-all moderation policy with instructions);
2. writes the migration `create_comments_tables` (fixed name: installing twice never makes a second copy) with `comments` and `comment_reactions`, with `t.tenant('<column>')` (the app's own tenant column) when `config/tenancy.ts` says `enabled: true` (or `--tenancy`); comments in that file are ignored;
3. adds `COMMENTS_ENABLED=true` and `COMMENTS_MAX_LENGTH=5000` to `.env` and `.env.example`;
4. lists `CommentsServiceProvider` in `bootstrap/providers.ts` and `comments` in `config/index.ts` through the devkit's `AppPatcher`;
5. prints the two lines to add to a subject's policy (`comment`) and how mentions are granted.

Idempotent and order-independent. Uninstall removes the provider, the config-index entry and the env keys, and keeps the files and the tables (dropping user content is a decision for a migration, never a side effect).

## 12. Connections used (integration map)

| # | Mechanism | Used for |
|---|---|---|
| 1 | Contracts | `Actor`, `Logger`, `Problem`, `ValidationIssue` |
| 2 | Container tokens | consumed: `PolicyRegistryToken`, `EventBusToken`, `LoggerToken`, `ClockToken`, `RateLimitStoreToken`, `NotificationManagerToken`, `NotificationsConfigToken`, and `SubjectResolverToken` (bound by the app); provided: `CommentsToken` (the service), `MentionResolverToken` (default resolver, replaceable) |
| 4 | Domain events | emits `comments.mentioned`; the ORM emits the `comment.*` / `comment_reaction.*` model events for its writes |
| 5 | Installer | `node strut install:comments` |
| 6 | HTTP | the JSON API (`app.addRoutes`, `api` group) |

Docs/17 needs rows for `CommentsToken`, `MentionResolverToken`, `SubjectResolverToken` (provided by the app) and the `comments.mentioned` event.

## 13. Threat model

| Threat | Mitigation | Tested by |
|---|---|---|
| **Cross-tenant read or write** (a tenant user reads, posts to, edits or reacts on another tenant's record or comment by id) | the subject and the comment are loaded in the caller's tenant (ORM scope, RLS on PostgreSQL); a miss is the same 404; inserts get the tenant from the ORM | `test/http.test.ts` ("tenancy"), `test/rls.test.ts` (PGlite, non-owner role) |
| **Commenting on, or reading, a record the actor can't view** | `view` first, on every request; `comment` for writes; no policy or no method denies; same 404 for hidden and missing | `test/http.test.ts` ("authorization") |
| **A policy evaluated on a record the app would never load** (global scopes, accessors skipped) | records loaded with the app's own class (`SubjectResolverToken`); plain rows only by opt-in; boot fails otherwise | `test/loading.test.ts` |
| **Shadow threads** (`/invoices/01` beside `/invoices/1`) | threads filed under the loaded record's own key | `test/loading.test.ts` ("one record, one thread") |
| **Mention-based user enumeration** | ids resolved through the user policy with the author as the user; misses dropped silently, identical answer for "missing" and "not allowed"; bounded per comment | `test/mentions.test.ts`, `test/http.test.ts` ("mentions") |
| **Notification leaks** (the body reaching someone who may not see the record) | notifications carry pointers only; reading needs `view` | `test/mentions.test.ts` ("notifications") |
| **Stored XSS** (HTML, script, `javascript:` links, entity tricks in a body) | text only, never HTML; JSON with escaped `<>&`, `nosniff`, CSP; the token parser keeps only safe link schemes | `test/body.test.ts`, `test/markdown.test.ts` (fuzzed), `test/http.test.ts` ("bodies") |
| **Trojan Source / invisible control text** | control, bidi-override, noncharacter and lone-surrogate code points refused | `test/body.test.ts` |
| **Editing or deleting another user's comment** | author check on actor type + id; moderators may delete, never edit | `test/http.test.ts` ("ownership") |
| **Reaction stuffing** (many reactions per user, unknown names) | closed set; unique index on comment + user; set-or-replace | `test/http.test.ts` ("reactions"), `test/store.test.ts` |
| **Oversized bodies, deep nesting, many mentions** | byte cap before reading; length and line caps; depth 1 by construction; mention cap | `test/http.test.ts` ("limits"), `test/body.test.ts` |
| **A body that freezes readers' browsers** (pathological Markdown) | constant-time closing-marker lookup; span window; depth 2 | `test/markdown.test.ts` (time budgets) |
| **An actor type folded into another identity** | unknown actor types are refused (treated as signed out), never mapped to `user` | `test/loading.test.ts` ("actorOf") |
| **Prototype pollution** (`__proto__`, `constructor` in JSON bodies or names) | strict member lists, `Object.hasOwn` lookups, null-prototype maps, refused names | `test/request.test.ts`, `test/http.test.ts` |
| **Rate-limit bypass** (switching tenant, subject, or parallel bursts) | per-actor key, shared store, count-then-compare | `test/http.test.ts` ("rate limits") |
| **CSRF** on cookie-authenticated writes | the `api` group's `csrf` middleware | `test/http.test.ts` ("csrf") |
| **The comment box takes the app down** (notification or event listener failures) | delivery after commit, errors caught and logged by name and code only | `test/mentions.test.ts` ("failure") |
