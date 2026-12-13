/**
 * The files `node strut install:comments` writes into an app: `config/comments.ts`, the
 * moderation policy and the migration for `comments` and `comment_reactions`. The app owns them
 * afterwards (the Laravel way).
 *
 * The migration's file name carries a fixed timestamp, so installing twice (or in any order with
 * other packages) never creates a second copy: the installer only writes it when it is missing.
 *
 * @module
 */

/** Where the installer writes the config file, relative to the app root. */
export const CONFIG_PATH = 'config/comments.ts'

/** Where the installer writes the moderation policy. */
export const POLICY_PATH = 'app/policies/comment.policy.ts'

/** The migration's file name (without folder). */
export const MIGRATION_FILE_NAME = '2026_12_13_000100_create_comments_tables.ts'

/** Where the installer writes the migration, relative to the app root. */
export const MIGRATION_PATH: string = `database/migrations/${MIGRATION_FILE_NAME}`

/**
 * The config file's source: plain data read from `.env`, so it can be cached with
 * `node strut config:cache`.
 *
 * @example
 * await fs.write(CONFIG_PATH, CONFIG_SOURCE)
 */
export const CONFIG_SOURCE: string = `// Comments (@strutvane/comments): threads, @mentions and reactions on the records below.
// Every value has a safe default; delete what you don't change.
//
// Who may do what is decided by each record's own policy (app/policies/<model>.policy.ts):
//   view(user, record)    → read the thread
//   comment(user, record) → post, reply, edit and delete their own comments, react
// Moderators (deleting anyone's comment) are decided in app/policies/comment.policy.ts.
// Nothing is allowed until a policy says so.
import { defineConfig } from '@strutvane/framework'

export default defineConfig((env) => ({
  enabled: env.boolean('COMMENTS_ENABLED', true),
  /**
   * Tables that take comments, for example: invoices: {}, tickets: { model: 'SupportTicket' }.
   * Their records are loaded with your own model classes, so global scopes apply to every check:
   * in a provider's register(), app.container.value(SubjectResolverToken, modelResolver({ invoices:
   * Invoice, users: User })) (both from '@strutvane/comments/provider'). A table whose model has no
   * global scopes or accessors its policy relies on may say { plainRows: true } instead.
   */
  subjects: {},
  /** Longest comment, in characters (at most 20000). */
  maxLength: env.integer('COMMENTS_MAX_LENGTH', 5000),
  /** 'text' and 'markdown' (a tiny subset the UI renders as text, never HTML). */
  formats: ['text', 'markdown'],
  /**
   * <@id> mentions: an id is kept only when the users policy (app/policies/user.policy.ts) allows
   * \`ability\` with the author as the user and the mentioned user as the record. The skeleton's
   * UserPolicy.view lets people see only themselves, so widen it (for example to members of the
   * same team) or set ability: 'mention' and write a mention() method that also checks the team:
   * a permissive mention() would let anyone mention any user of the platform.
   * Users are loaded the app's way: bind SubjectResolverToken (see subjects) with your User model,
   * or set plainRows: true when it has no global scopes its policy relies on.
   */
  mentions: { enabled: true, table: 'users', model: 'User', ability: 'view', max: 10 },
  /** Mention notifications through the framework's notifications (database = the in-app bell). */
  notifications: { mentions: true, via: ['database'] },
  /** Requests per user per minute. */
  rateLimits: { writes: 30, reactions: 60 },
  path: '/api/comments',
}))
`

/**
 * The moderation policy's source: denies everyone until the app says who moderates.
 *
 * @example
 * await fs.write(POLICY_PATH, POLICY_SOURCE)
 */
export const POLICY_SOURCE: string = `// Who may moderate comments (@strutvane/comments): delete anyone's comment on a record they can
// view. Deny by default: nobody may, until you say who.
//
// Authors always manage their own comments (with the record policy's comment ability); this
// policy is only for removing other people's.
import type { AuthUser } from '@strutvane/framework'

interface ModerationContext {
  readonly subjectType: string
  readonly subjectId: string
  readonly subject: object
}

export default class CommentPolicy {
  moderate(user: AuthUser | null, context: ModerationContext): boolean {
    // For example: return user !== null && user.roles.includes('moderator')
    // With teams, check the role the user holds in the current team.
    void user
    void context
    return false
  }
}
`

/**
 * The migration's source. With tenancy on (`config/tenancy.ts` says `enabled: true`), both tables
 * get the tenant column, so the ORM scopes them and PostgreSQL enables row-level security for
 * them (ADR-0007), and their indexes lead with the tenant.
 *
 * @example
 * await fs.write(MIGRATION_PATH, migrationSource(false))
 */
export function migrationSource(tenancy: boolean, column = 'tenant_id'): string {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(column))
    throw new TypeError('The tenant column must be a lowercase column name, such as tenant_id.')
  const tenant = tenancy ? `        t.tenant('${column}')\n` : ''
  const lead = tenancy ? `'${column}', ` : ''
  return `import { migration } from '@strutvane/framework/schema'

// Comments (@strutvane/comments). A comment belongs to a record by table + id (subject_type,
// subject_id); parent_id is the thread's root for a reply (one level). body is plain text, never
// HTML. mentions are the resolved user ids; notified the ones already told. Times are epoch
// milliseconds. A deleted comment keeps its row (removed_at, removed_by) with an empty body.
// { internal: true }: no API resource and no admin screen of their own.
export default migration({
  up(schema) {
    schema.create(
      'comments',
      (t) => {
        t.id()
${tenant}        t.string('subject_type', 64)
        t.string('subject_id', 128)
        t.bigInteger('parent_id').nullable()
        t.string('author_type', 32)
        t.string('author_id', 128)
        t.text('body')
        t.string('format', 16)
        t.json('mentions')
        t.json('notified')
        t.bigInteger('posted_at')
        t.bigInteger('edited_at').nullable()
        t.bigInteger('removed_at').nullable()
        t.string('removed_by', 16).nullable()
        t.index([${lead}'subject_type', 'subject_id'])
        t.index([${lead}'parent_id'])
        t.index([${lead}'author_type', 'author_id'])
      },
      { internal: true },
    )
    schema.create(
      'comment_reactions',
      (t) => {
        t.id()
${tenant}        t.foreignId('comment_id').constrained('comments').cascadeOnDelete()
        t.string('user_type', 32)
        t.string('user_id', 128)
        t.string('reaction', 32)
        t.bigInteger('reacted_at')
        t.unique(['comment_id', 'user_type', 'user_id'])
      },
      { internal: true },
    )
  },
  down(schema) {
    schema.dropIfExists('comment_reactions')
    schema.dropIfExists('comments')
  },
})
`
}
