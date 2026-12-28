/**
 * The `comments` and `comment_reactions` tables: pages of a thread, one comment, writes, and
 * reactions.
 *
 * Every read and write goes through the framework's ORM, so in a tenancy app the tenant scope
 * applies on every engine and PostgreSQL's row-level security sees the tenant (ADR-0007); writes
 * go through `save()` / `forceCreate()`, so the ORM's model events (`comment.created`, …) fire for
 * apps that listen (an activity log, say). The two hand-written statements (the grouped reaction
 * count and clearing a deleted comment's reactions) name their tenant explicitly and are marked
 * with `unsafeRaw`: the ORM has no bulk deletes, and its 0.5 aggregates are not a like-for-like swap for the count yet (RFC §10 gap 6).
 *
 * Times are epoch milliseconds (`BIGINT`), set from the app's clock. Ids are auto-increment: their
 * order is the thread's order and the cursor.
 *
 * @module
 */
import {
  type SqlFragment,
  sql,
  UniqueViolationError,
  unsafeRaw,
} from '@strutvane/framework/database'
import { isReaction, type Reaction } from './names.ts'
import {
  jsonValue,
  type ModelRow,
  numberValue,
  type RowModel,
  type RowQuery,
  rowModel,
  textValue,
} from './orm.ts'
import type { CommentFormat } from './settings.ts'

/** The comments table. */
export const COMMENTS_TABLE = 'comments'

/** The reactions table. */
export const REACTIONS_TABLE = 'comment_reactions'

/** Most comments one page returns. */
export const MAX_LIMIT = 100

/** Comments one page returns when no limit is given. */
export const DEFAULT_LIMIT = 50

/** Most ids remembered as "already notified" per comment (edits can't re-notify past it). */
export const MAX_NOTIFIED = 50

/**
 * The record a thread belongs to.
 *
 * @example
 * const subject: SubjectRef = { type: 'invoices', id: '42' }
 */
export interface SubjectRef {
  readonly type: string
  readonly id: string
}

/**
 * Who did something: an actor's type and id.
 *
 * @example
 * const author: ActorRef = { type: 'user', id: '7' }
 */
export interface ActorRef {
  readonly type: string
  readonly id: string
}

/**
 * A stored comment.
 *
 * @example
 * const comment: StoredComment = { id: '1', parentId: undefined, subject: { type: 'invoices', id: '42' }, author: { type: 'user', id: '7' }, body: 'Hi', format: 'text', mentions: [], notified: [], postedAt: 0, editedAt: undefined, removedAt: undefined, removedBy: undefined }
 */
export interface StoredComment {
  readonly id: string
  readonly parentId: string | undefined
  readonly subject: SubjectRef
  readonly author: ActorRef
  readonly body: string
  readonly format: CommentFormat
  /** Resolved mention ids (the ones the author may mention). */
  readonly mentions: readonly string[]
  /** Ids already notified for this comment. */
  readonly notified: readonly string[]
  readonly postedAt: number
  readonly editedAt: number | undefined
  readonly removedAt: number | undefined
  readonly removedBy: 'author' | 'moderator' | undefined
}

/**
 * A new comment, already checked.
 *
 * @example
 * const input: NewComment = { subject, parentId: undefined, author, body: 'Hi', format: 'text', mentions: [], postedAt: Date.now() }
 */
export interface NewComment {
  readonly subject: SubjectRef
  readonly parentId: string | undefined
  readonly author: ActorRef
  readonly body: string
  readonly format: CommentFormat
  readonly mentions: readonly string[]
  readonly postedAt: number
}

/**
 * One page of a thread, oldest first.
 *
 * @example
 * const page: CommentPage = { data: [], nextCursor: null }
 */
export interface CommentPage {
  readonly data: readonly StoredComment[]
  /** The id to pass as `cursor` for the next page, or `null` on the last page. */
  readonly nextCursor: string | null
}

/**
 * Reactions of a set of comments: counts per name, and the reader's own.
 *
 * @example
 * const summary: ReactionSummary = { counts: new Map([['1', { heart: 2 }]]), mine: new Map([['1', 'heart']]) }
 */
export interface ReactionSummary {
  readonly counts: ReadonlyMap<string, Readonly<Partial<Record<Reaction, number>>>>
  readonly mine: ReadonlyMap<string, Reaction>
}

/**
 * Options for {@link CommentStore}.
 *
 * @example
 * new CommentStore({ tenant: () => currentTenant() })
 */
export interface CommentStoreOptions {
  /** The active tenant (required for the hand-written statements when the table has a tenant column). */
  readonly tenant?: () => string | undefined
  readonly comments?: RowModel
  readonly reactions?: RowModel
}

/**
 * The store over the two tables (see the module docs).
 *
 * @example
 * const store = new CommentStore()
 * await store.page({ type: 'invoices', id: '42' }, undefined, 50)
 */
export class CommentStore {
  readonly #comments: RowModel
  readonly #reactions: RowModel
  readonly #tenant: () => string | undefined

  constructor(options: CommentStoreOptions = {}) {
    this.#comments = options.comments ?? rowModel(COMMENTS_TABLE)
    this.#reactions = options.reactions ?? rowModel(REACTIONS_TABLE)
    this.#tenant = options.tenant ?? (() => undefined)
  }

  /**
   * A page of a thread, oldest first, after `cursor` (an id from the previous page).
   *
   * @example
   * await store.page(subject, undefined, 50)
   */
  async page(subject: SubjectRef, cursor: string | undefined, limit: number): Promise<CommentPage> {
    let query: RowQuery = this.#subjectQuery(subject)
    if (cursor !== undefined) query = query.where('id', '>', Number(cursor))
    const rows = await query
      .orderBy('id', 'asc')
      .limit(limit + 1)
      .get()
    const data = rows.slice(0, limit).map(toComment)
    const last = data.at(-1)
    return { data, nextCursor: rows.length > limit && last !== undefined ? last.id : null }
  }

  /**
   * One comment of `subject` (deleted ones too), with its row for updates; `undefined` when the
   * id isn't a comment of this subject in this tenant.
   *
   * @example
   * await store.find(subject, '12')
   */
  async find(
    subject: SubjectRef,
    id: string,
  ): Promise<{ readonly row: ModelRow; readonly comment: StoredComment } | undefined> {
    const row = await this.#subjectQuery(subject).where('id', Number(id)).first()
    return row === undefined ? undefined : { row, comment: toComment(row) }
  }

  /**
   * Insert a comment (the ORM fills the tenant column).
   *
   * @example
   * await store.create(input)
   */
  async create(input: NewComment): Promise<StoredComment> {
    const row = await this.#comments.forceCreate({
      subject_type: input.subject.type,
      subject_id: input.subject.id,
      parent_id: input.parentId === undefined ? null : Number(input.parentId),
      author_type: input.author.type,
      author_id: input.author.id,
      body: input.body,
      format: input.format,
      mentions: [...input.mentions],
      notified: [],
      posted_at: input.postedAt,
      edited_at: null,
      removed_at: null,
      removed_by: null,
    })
    return toComment(row)
  }

  /**
   * Replace a comment's body and mentions (an edit).
   *
   * @example
   * await store.edit(row, { body: 'Fixed', format: 'text', mentions: [], editedAt: Date.now() })
   */
  async edit(
    row: ModelRow,
    changes: {
      readonly body: string
      readonly format: CommentFormat
      readonly mentions: readonly string[]
      readonly editedAt: number
    },
  ): Promise<StoredComment> {
    Object.assign(row, {
      body: changes.body,
      format: changes.format,
      mentions: [...changes.mentions],
      edited_at: changes.editedAt,
    })
    await row.save()
    return toComment(row)
  }

  /**
   * Remember that `ids` were notified for a comment (bounded by {@link MAX_NOTIFIED}).
   *
   * @example
   * await store.markNotified(row, ['7'])
   */
  async markNotified(row: ModelRow, ids: readonly string[]): Promise<void> {
    const before = stringList(jsonValue(row['notified']))
    const next = [...new Set([...before, ...ids])].slice(0, MAX_NOTIFIED)
    if (next.length === before.length) return
    Object.assign(row, { notified: next })
    await row.save()
  }

  /**
   * Soft-delete a comment: the row stays (the thread keeps its shape), its body and mentions are
   * erased, and who removed it is kept. Then its reactions are removed.
   *
   * @example
   * await store.remove(row, 'author', Date.now())
   */
  async remove(row: ModelRow, by: 'author' | 'moderator', at: number): Promise<StoredComment> {
    Object.assign(row, { body: '', mentions: [], removed_at: at, removed_by: by })
    await row.save()
    const comment = toComment(row)
    await this.#clearReactions(comment.id)
    return comment
  }

  /**
   * Reaction counts and the reader's own reactions for `ids` (one grouped query plus one small
   * ORM query).
   *
   * @example
   * await store.reactions(['1', '2'], { type: 'user', id: '7' })
   */
  async reactions(ids: readonly string[], reader: ActorRef): Promise<ReactionSummary> {
    const counts = new Map<string, Partial<Record<Reaction, number>>>()
    const mine = new Map<string, Reaction>()
    if (ids.length === 0) return { counts, mine }
    const keys = ids.map((id) => Number(id))
    const tenant = this.#tenantCondition()
    const statement = sql`SELECT ${sql.id('comment_id')} AS comment_id, ${sql.id('reaction')} AS reaction, COUNT(*) AS n FROM ${sql.id(REACTIONS_TABLE)} WHERE ${tenant.where}${sql.id('comment_id')} IN (${sql.join(
      keys.map((key) => sql`${key}`),
      ', ',
    )}) GROUP BY ${sql.id('comment_id')}, ${sql.id('reaction')}`
    const result = await this.#reactions
      .connection()
      .run(unsafeRaw('comments reaction counts', statement), tenant.options)
    for (const row of result.rows) {
      const reaction = row['reaction']
      if (!isReaction(reaction)) continue
      const id = String(row['comment_id'])
      const entry = counts.get(id) ?? {}
      entry[reaction] = Number(row['n'])
      counts.set(id, entry)
    }
    const own = await this.#reactions
      .query()
      .whereIn('comment_id', keys)
      .where('user_type', reader.type)
      .where('user_id', reader.id)
      .get()
    for (const row of own) {
      const reaction = row['reaction']
      if (isReaction(reaction)) mine.set(String(row['comment_id']), reaction)
    }
    return { counts, mine }
  }

  /**
   * Set (or replace) `user`'s reaction on a comment: one per user per comment, enforced by a
   * unique index. A lost insert race (two requests at once) becomes an update.
   *
   * @example
   * await store.react('12', { type: 'user', id: '7' }, 'heart', Date.now())
   */
  async react(commentId: string, user: ActorRef, reaction: Reaction, at: number): Promise<void> {
    const existing = await this.#ownReaction(commentId, user)
    if (existing !== undefined) {
      await this.#update(existing, reaction, at)
      return
    }
    try {
      await this.#reactions.forceCreate({
        comment_id: Number(commentId),
        user_type: user.type,
        user_id: user.id,
        reaction,
        reacted_at: at,
      })
    } catch (error) {
      if (!(error instanceof UniqueViolationError)) throw error
      const winner = await this.#ownReaction(commentId, user)
      if (winner === undefined) throw error
      await this.#update(winner, reaction, at)
    }
  }

  /**
   * Remove `user`'s reaction on a comment (nothing to do when there is none).
   *
   * @example
   * await store.unreact('12', { type: 'user', id: '7' })
   */
  async unreact(commentId: string, user: ActorRef): Promise<void> {
    const existing = await this.#ownReaction(commentId, user)
    if (existing !== undefined) await existing.forceDelete()
  }

  #subjectQuery(subject: SubjectRef): RowQuery {
    return this.#comments
      .query()
      .where('subject_type', subject.type)
      .where('subject_id', subject.id)
  }

  #ownReaction(commentId: string, user: ActorRef): Promise<ModelRow | undefined> {
    return this.#reactions
      .query()
      .where('comment_id', Number(commentId))
      .where('user_type', user.type)
      .where('user_id', user.id)
      .first()
  }

  async #update(row: ModelRow, reaction: Reaction, at: number): Promise<void> {
    if (row['reaction'] === reaction) return
    Object.assign(row, { reaction, reacted_at: at })
    await row.save()
  }

  async #clearReactions(commentId: string): Promise<void> {
    const tenant = this.#tenantCondition()
    await this.#reactions
      .connection()
      .run(
        unsafeRaw(
          'comments: clear the reactions of a deleted comment',
          sql`DELETE FROM ${sql.id(REACTIONS_TABLE)} WHERE ${tenant.where}${sql.id('comment_id')} = ${Number(commentId)}`,
        ),
        tenant.options,
      )
  }

  /**
   * The tenant condition of a hand-written statement on `comment_reactions`: `tenant_col = ? AND `
   * and the tenant set for the transaction (so RLS sees it), or nothing when the table has no
   * tenant column. The column comes from the table itself (the ORM's schema snapshot), the same
   * source the ORM's tenant scope uses, never from a config key an app may not have. A tenant
   * column and no active tenant fails closed.
   */
  #tenantCondition(): {
    readonly where: SqlFragment
    readonly options: { readonly tenantId?: string }
  } {
    const column = tenantColumnOf(this.#reactions)
    const tenant = this.#tenant()
    // No tenant column: still run in the active tenant when there is one, so any row-level
    // security on the table (a hand-written tenant column) sees it.
    if (column === undefined)
      return { where: sql``, options: tenant === undefined ? {} : { tenantId: tenant } }
    if (tenant === undefined)
      throw Object.assign(new Error('A tenant is required for the comments tables.'), {
        name: 'TenantRequiredError',
        code: 'tenant_required',
      })
    return {
      where: sql`${sql.id(column)} = ${tenant} AND `,
      options: { tenantId: tenant },
    }
  }
}

/** The table's tenant column (`t.tenant()`), from the schema snapshot. */
function tenantColumnOf(model: RowModel): string | undefined {
  for (const [name, column] of model.info().columns) if (column.tenant === true) return name
  return undefined
}

function toComment(row: ModelRow): StoredComment {
  const removedBy = row['removed_by']
  const format = row['format']
  return {
    id: String(row['id']),
    parentId: textValue(row['parent_id']),
    subject: { type: String(row['subject_type']), id: String(row['subject_id']) },
    author: { type: String(row['author_type']), id: String(row['author_id']) },
    body: String(row['body'] ?? ''),
    format: format === 'markdown' ? 'markdown' : 'text',
    mentions: stringList(jsonValue(row['mentions'])),
    notified: stringList(jsonValue(row['notified'])),
    postedAt: numberValue(row['posted_at']) ?? 0,
    editedAt: numberValue(row['edited_at']),
    removedAt: numberValue(row['removed_at']),
    removedBy: removedBy === 'author' || removedBy === 'moderator' ? removedBy : undefined,
  }
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []
}
