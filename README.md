# @strutvane/comments

[![npm](https://img.shields.io/npm/v/@strutvane/comments)](https://www.npmjs.com/package/@strutvane/comments)

**npm:** [`@strutvane/comments`](https://www.npmjs.com/package/@strutvane/comments) · **Changelog:** [CHANGELOG.md](CHANGELOG.md) · **Docs:** [strutvane-docs.vercel.app](https://strutvane-docs.vercel.app/)

Threaded comments, @mentions and reactions on any record of a [Strutvane](https://github.com/vishwajit-vm/strutvane) app: the discussion under a deal, a ticket or an invoice. Tenant-scoped, authorized by your own policies, plain text only (XSS-safe by design).

| | |
|---|---|
| Package | `@strutvane/comments` (0.1.0 on npm) |
| Needs | `@strutvane/framework` `^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0` (peer) |
| Design | [`RFC.md`](./RFC.md) (threat model in §13) |
| License | MIT © Vishwajit Mall |

## Install

```bash
npm install @strutvane/comments
node strut install:comments      # config, moderation policy, migration, .env keys, provider
node strut migrate
```

The installer writes `config/comments.ts`, `app/policies/comment.policy.ts`, the `create_comments_tables` migration (with the tenant column and PostgreSQL row-level security when the app has teams), `COMMENTS_ENABLED` and `COMMENTS_MAX_LENGTH` in `.env` and `.env.example`, and lists `CommentsServiceProvider` in `bootstrap/providers.ts`. Running it twice changes nothing; `--tenancy` / `--no-tenancy` overrides the detection.

## Allow comments on a model

1. List the table in `config/comments.ts`:

   ```ts
   subjects: { invoices: {}, tickets: { model: 'SupportTicket' } },
   ```

   and tell the package which model classes load those records (and your users), so their global scopes and accessors apply to every check, in a provider's `register()`:

   ```ts
   import { modelResolver, SubjectResolverToken } from '@strutvane/comments/provider'
   app.container.value(SubjectResolverToken, modelResolver({ invoices: Invoice, tickets: SupportTicket, users: User }))
   ```

   A model without global scopes or accessors its policy relies on may instead say `invoices: { plainRows: true }` (and `mentions: { plainRows: true }` for users). A listed table with neither stops the boot. Subjects and users need an `id` primary key (`t.id()` or `t.uuid('id')`, what every Strutvane migration writes): a record is looked up and threaded by it. Only list tables whose keys are never reused (auto-increment ids, UUIDs): comments stay when a record is hard-deleted.

2. Say who may write, in that model's policy. `view` already decides who reads the thread; `comment` decides who writes. A missing method denies, so read-only roles stay read-only:

   ```ts
   // app/policies/invoice.policy.ts
   comment(user: AuthUser | null, invoice: Invoice) {
     return this.view(user, invoice) && !user?.roles.includes('auditor')
   }
   ```

3. Optionally, name moderators (people who may delete anyone's comment) in `app/policies/comment.policy.ts`:

   ```ts
   moderate(user: AuthUser | null, context: { subjectType: string; subjectId: string; subject: object }) {
     return user !== null && user.roles.includes('moderator')
   }
   ```

## The API

Under `/api/comments` (the `api` middleware group: CSRF for cookie sessions, `throttle:api`):

| Request | Needs | Answer |
|---|---|---|
| `GET /api/comments/{table}/{id}?cursor=&limit=` | `view` | `200 { data, next_cursor, permissions: { comment, moderate } }` |
| `POST /api/comments/{table}/{id}` `{ "body", "parent_id"?, "format"? }` | `view` + `comment` | `201 { data }` |
| `PATCH /api/comments/{table}/{id}/{comment}` `{ "body", "format"? }` | the author, `view` + `comment` | `200 { data }` |
| `DELETE /api/comments/{table}/{id}/{comment}` | the author (`comment`), or `moderate` | `204` |
| `PUT /api/comments/{table}/{id}/{comment}/reaction` `{ "reaction" }` | `view` + `comment` | `200 { data }` |
| `DELETE /api/comments/{table}/{id}/{comment}/reaction` | `view` + `comment` | `200 { data }` |

A comment:

```json
{
  "id": "13", "parent_id": "12", "author": { "type": "user", "id": "7" },
  "body": "Approved, thanks <@9>", "format": "text", "mentions": ["9"],
  "reactions": { "thumbs_up": 2 }, "my_reaction": "thumbs_up",
  "posted_at": "2026-12-13T10:00:00.000Z", "edited_at": null,
  "deleted": false, "deleted_by": null, "own": true
}
```

- **Threads** have one reply level: replying to a reply joins the same thread. The list is flat, oldest first, so a reply never comes before its root.
- **Deleting** keeps the comment's place in the thread (`deleted: true`, `body: null`) and erases its text, mentions and reactions from the database.
- **Reactions** are `thumbs_up`, `thumbs_down`, `laugh`, `hooray`, `confused`, `heart`, `rocket`, `eyes`: one per person per comment (`PUT` replaces yours).
- **Errors** are RFC 9457 problems with stable codes (`comments_not_found`, `comments_forbidden`, `comments_validation_failed` with every issue, `comments_rate_limited` with `Retry-After`, …). A record you may not see is the same `404` as one that doesn't exist.

App code can use the same operations, with the same checks, through `app.make(CommentsToken)` (`thread`, `post`, `edit`, `remove`, `react`).

## Mentions

Write `<@id>` in a body (your UI's user picker inserts it). On save, each id is loaded the app's way (the `users` entry of your `SubjectResolverToken`, or `mentions.plainRows`) and kept only when **the author may see that user**: the user model's policy (`app/policies/user.policy.ts`) is asked `view` (or the ability in `mentions.ability`) with the author as the user. The skeleton's `UserPolicy.view` only lets people see themselves, so widen it (for example to members of the same team) or set `ability: 'mention'` and write a `mention()` method (scoped to the team too: a permissive one would let anyone mention any user of the platform). Ids that don't resolve are dropped silently: a user who doesn't exist and one you may not see look the same, so mentions can't be used to list users.

New mentions (not the author, and only the first time on a comment) get:

- a `comments.mentioned` event on the app's event bus: `{ commentId, subjectType, subjectId, author, userIds }`;
- the `comment-mentioned` notification over `notifications.via` (default `['database']`, the in-app bell; run `node strut notifications:table` once). It carries pointers only (`comment_id`, `subject_type`, `subject_id`, `author_type`, `author_id`), never the text: reading it still needs `view` on the record.

To resolve mentions your own way (a directory, team membership), bind `MentionResolverToken` before boot.

## Rendering bodies safely

Bodies are stored and served as **plain text**; nothing is ever turned into HTML on the server. A UI renders them with the exported parser, which returns tokens, never markup:

```ts
import { parseCommentBody } from '@strutvane/comments'

const blocks = parseCommentBody(comment.body, { format: comment.format, mentions: comment.mentions })
// [{ type: 'paragraph', children: [{ type: 'text', text: 'Approved, thanks ' }, { type: 'mention', id: '9' }] }]
```

Render each token as an element or text node you create (React does this by default); never use `dangerouslySetInnerHTML`. The Markdown subset is paragraphs, line breaks, `**strong**`, `_em_`, `` `code` ``, fenced code blocks and `[links](https://…)`; links keep only `https:`, `http:`, `mailto:` and app paths. Bodies with control characters or bidirectional overrides ("Trojan Source") are refused on write.

## Configuration

`config/comments.ts` (every key is checked at boot; an unknown key stops the boot):

| Key | Default | |
|---|---|---|
| `enabled` | `true` (`COMMENTS_ENABLED`) | serve the API |
| `subjects` | `{}` | tables that take comments: `{ invoices: {}, tickets: { model: 'SupportTicket', plainRows?: true } }` |
| `maxLength` | `5000` (`COMMENTS_MAX_LENGTH`, at most 20000) | characters per body |
| `maxLines` | `500` | lines per body |
| `maxBodyBytes` | `32768` | request size |
| `formats` | `['text', 'markdown']` | what a comment may declare |
| `mentions` | `{ enabled: true, table: 'users', model: 'User', ability: 'view', max: 10, plainRows: false }` | see Mentions |
| `notifications` | `{ mentions: true, via: ['database'] }` | mention notifications |
| `rateLimits` | `{ writes: 30, reactions: 60 }` | per actor per minute, on the app's rate-limit store |
| `moderationPolicy` | `'Comment'` | the policy target asked `moderate` |
| `messages` | `{}` | overrides for the `comments.*` message catalog |
| `path` | `/api/comments` | where the API is mounted |

## Security

- **Deny by default:** no policy or no method means no access; only a literal `true` allows.
- **Tenant-scoped:** the ORM's tenant scope on every query, plus RESTRICTIVE row-level security on PostgreSQL (ADR-0007).
- **No enumeration:** hidden and missing records, comments of other records or tenants, and unresolved mentions all look the same.
- **Bounded:** request size, body length and lines, mentions per comment, one reply level, rate limits per actor (keyed on the actor, not the tenant or address, and counted before any database work).
- **Text only:** HTML is never stored or produced; JSON answers escape `<`, `>` and `&`, with `nosniff` and a `default-src 'none'` CSP.

## Not in 0.1

The UI (a Comments tab needs ui's detail-tab registry), mention autocomplete, edit history (list `comments` in `@strutvane/activity-log` for an audit trail), resolve/unresolve, attachments, live updates, and cleanup when a record is hard-deleted. See RFC §2 and §10.

## Development

```bash
npm ci
npm run ci     # Biome, tsc, Vitest with coverage, tsdown
```

No Docker: the tests run SQLite (`node:sqlite`) and PGlite (PostgreSQL in WebAssembly, with a non-owner role for row-level security) in process.

## Author

Strutvane is created and maintained by **Vishwajit Mall** — [@vishwajitvm](https://github.com/vishwajitvm) · vishwajitmall50@gmail.com

Trademarks: see [TRADEMARKS.md](TRADEMARKS.md).
