/**
 * The comment operations, with every check of RFC §3–§8, independent of HTTP: reading a thread,
 * posting, editing, deleting, reacting. The route handlers parse requests and call this; an app
 * may call it too (`app.make(CommentsToken)`) with a user of its own, and gets exactly the same
 * authorization.
 *
 * **Deny by default, without enumeration.** Every operation first resolves the subject: an
 * unlisted table, a malformed id, a missing or soft-deleted record, another tenant's record, no
 * policy, a policy that says no or throws, or no tenant in a tenancy app is the same
 * `404 comments_not_found`. Writes then need the subject policy's `comment` (`403` without it:
 * the caller can already read the thread, so that answer reveals nothing). A comment id that isn't
 * on this subject in this tenant is `404` too.
 *
 * @module
 */
import type { AuthUser, PolicyRegistry } from '@strutvane/framework'
import type { Logger } from '@strutvane/framework/contracts'
import { checkBody, mentionedIds } from './body.ts'
import { CommentsProblem, isTenantRequired } from './errors.ts'
import { invalid, issue } from './http/request.ts'
import type { MentionResolver } from './mentions.ts'
import { ACTOR_TYPE, COMMENT_ID, KEY_TEXT, keyText, REACTIONS, type Reaction } from './names.ts'
import type { MentionDispatcher } from './notify.ts'
import type { ModelRow } from './orm.ts'
import { type ModerationContext, may } from './policy.ts'
import type { CommentFormat, CommentsSettings } from './settings.ts'
import {
  type ActorRef,
  type CommentStore,
  MAX_NOTIFIED,
  type ReactionSummary,
  type StoredComment,
  type SubjectRef,
} from './store.ts'

/**
 * One comment as the API serves it.
 *
 * @example
 * const view: CommentView = { id: '1', parent_id: null, author: { type: 'user', id: '7' }, body: 'Hi', format: 'text', mentions: [], reactions: {}, my_reaction: null, posted_at: '2026-12-13T10:00:00.000Z', edited_at: null, deleted: false, deleted_by: null, own: true }
 */
export interface CommentView {
  readonly id: string
  readonly parent_id: string | null
  readonly author: { readonly type: string; readonly id: string }
  /** The text, or `null` once deleted. Render it as text, never as HTML (RFC §9). */
  readonly body: string | null
  readonly format: CommentFormat
  readonly mentions: readonly string[]
  readonly reactions: Readonly<Partial<Record<Reaction, number>>>
  readonly my_reaction: Reaction | null
  readonly posted_at: string
  readonly edited_at: string | null
  readonly deleted: boolean
  readonly deleted_by: 'author' | 'moderator' | null
  /** The reader wrote it. */
  readonly own: boolean
}

/**
 * A page of a thread.
 *
 * @example
 * const thread: ThreadView = { data: [], next_cursor: null, permissions: { comment: true, moderate: false } }
 */
export interface ThreadView {
  readonly data: readonly CommentView[]
  readonly next_cursor: string | null
  /** What the reader may do here, for the UI's buttons. */
  readonly permissions: { readonly comment: boolean; readonly moderate: boolean }
}

/**
 * A new comment's input, as the client sent it (unchecked).
 *
 * @example
 * const input: PostInput = { body: 'Thanks <@7>', parentId: '12' }
 */
export interface PostInput {
  readonly body: unknown
  readonly parentId?: unknown
  readonly format?: unknown
}

/**
 * What the service needs.
 *
 * @example
 * new CommentsService({ settings, store, policies, resolver, dispatcher, now, tenant, logger })
 */
export interface CommentsServiceOptions {
  readonly settings: CommentsSettings
  readonly store: CommentStore
  readonly policies: () => PolicyRegistry
  /**
   * How a subject table's records are loaded (`subjects.ts`: the app's resolver, or plain rows
   * when the table opted in); `undefined` refuses the table.
   */
  readonly loaders: (table: string) => ((id: string) => Promise<object | undefined>) | undefined
  readonly resolver: () => MentionResolver
  readonly dispatcher: MentionDispatcher
  /** Epoch milliseconds (the app's clock). */
  readonly now: () => number
  /** The request's tenant, when there is one. */
  readonly tenant: () => string | undefined
  readonly logger: Logger
}

/** A subject the reader may view, resolved once per operation. */
interface Access {
  readonly subject: SubjectRef
  readonly record: object
  readonly model: string
  readonly registry: PolicyRegistry
  readonly user: AuthUser
  readonly actor: ActorRef
}

/**
 * The comment operations (see the module docs).
 *
 * @example
 * const thread = await service.thread(user, 'invoices', '42', { cursor: undefined, limit: 50 })
 */
export class CommentsService {
  readonly #options: CommentsServiceOptions
  #lastLoadWarning = Number.NEGATIVE_INFINITY

  constructor(options: CommentsServiceOptions) {
    this.#options = options
  }

  /**
   * A page of a thread (oldest first), with reaction counts and the reader's permissions.
   *
   * @throws CommentsProblem `comments_unauthenticated`, `comments_not_found`
   * @example
   * await service.thread(user, 'invoices', '42', { cursor: undefined, limit: 50 })
   */
  async thread(
    user: AuthUser | null,
    table: string,
    id: string,
    page: { readonly cursor: string | undefined; readonly limit: number },
  ): Promise<ThreadView> {
    const access = await this.#access(user, table, id)
    const result = await this.#options.store.page(access.subject, page.cursor, page.limit)
    const summary = await this.#options.store.reactions(
      result.data.filter((comment) => comment.removedAt === undefined).map((comment) => comment.id),
      access.actor,
    )
    return {
      data: result.data.map((comment) => view(comment, summary, access.actor)),
      next_cursor: result.nextCursor,
      permissions: {
        comment: await this.#mayComment(access),
        moderate: await this.#mayModerate(access),
      },
    }
  }

  /**
   * Post a comment or a reply. A reply to a reply joins the same thread (depth 1 by construction).
   *
   * @throws CommentsProblem `comments_not_found`, `comments_forbidden`, `comments_validation_failed`
   * @example
   * await service.post(user, 'invoices', '42', { body: 'Approved' })
   */
  async post(
    user: AuthUser | null,
    table: string,
    id: string,
    input: PostInput,
  ): Promise<CommentView> {
    const access = await this.#writable(user, table, id)
    const catalog = this.#options.settings.messages
    const parentId = commentIdOf(input.parentId)
    if (parentId === false) throw invalid([issue(['parent_id'], 'invalid_id', {}, catalog)])
    const { text, format, mentions } = await this.#content(access, input.body, input.format)
    let root: string | undefined
    if (typeof parentId === 'string') {
      const parent = await this.#options.store.find(access.subject, parentId)
      if (parent === undefined || parent.comment.removedAt !== undefined)
        throw invalid([issue(['parent_id'], 'invalid_parent', {}, catalog)])
      root = parent.comment.parentId ?? parent.comment.id
    }
    const comment = await this.#options.store.create({
      subject: access.subject,
      parentId: root,
      author: access.actor,
      body: text,
      format,
      mentions,
      postedAt: this.#options.now(),
    })
    await this.#notify(comment, mentions)
    return view(comment, EMPTY_SUMMARY, access.actor)
  }

  /**
   * Edit one's own comment: the body and mentions are replaced; only users mentioned for the first
   * time on this comment are notified.
   *
   * @throws CommentsProblem `comments_not_found`, `comments_forbidden`, `comments_deleted`, `comments_validation_failed`
   * @example
   * await service.edit(user, 'invoices', '42', '13', { body: 'Fixed typo' })
   */
  async edit(
    user: AuthUser | null,
    table: string,
    id: string,
    commentId: string,
    input: Omit<PostInput, 'parentId'>,
  ): Promise<CommentView> {
    const access = await this.#writable(user, table, id)
    const found = await this.#comment(access, commentId)
    if (!sameActor(found.comment.author, access.actor))
      throw new CommentsProblem('comments_forbidden')
    if (found.comment.removedAt !== undefined) throw new CommentsProblem('comments_deleted')
    const { text, format, mentions } = await this.#content(access, input.body, input.format)
    const comment = await this.#options.store.edit(found.row, {
      body: text,
      format,
      mentions,
      editedAt: this.#options.now(),
    })
    await this.#notify(comment, mentions)
    const summary = await this.#options.store.reactions([comment.id], access.actor)
    return view(comment, summary, access.actor)
  }

  /**
   * Soft-delete a comment: the author (with `comment`) or a moderator. Deleting a deleted comment
   * is a no-op.
   *
   * @throws CommentsProblem `comments_not_found`, `comments_forbidden`
   * @example
   * await service.remove(user, 'invoices', '42', '13')
   */
  async remove(user: AuthUser | null, table: string, id: string, commentId: string): Promise<void> {
    const access = await this.#access(user, table, id)
    const found = await this.#comment(access, commentId)
    if (found.comment.removedAt !== undefined) return
    let by: 'author' | 'moderator'
    if (sameActor(found.comment.author, access.actor) && (await this.#mayComment(access)))
      by = 'author'
    else if (await this.#mayModerate(access)) by = 'moderator'
    else throw new CommentsProblem('comments_forbidden')
    await this.#options.store.remove(found.row, by, this.#options.now())
  }

  /**
   * Set (a reaction name) or clear (`undefined`) the reader's reaction on a live comment.
   *
   * @throws CommentsProblem `comments_not_found`, `comments_forbidden`, `comments_deleted`, `comments_validation_failed`
   * @example
   * await service.react(user, 'invoices', '42', '13', 'heart')
   */
  async react(
    user: AuthUser | null,
    table: string,
    id: string,
    commentId: string,
    reaction: unknown,
  ): Promise<CommentView> {
    const access = await this.#writable(user, table, id)
    if (reaction !== undefined && !(REACTIONS as readonly unknown[]).includes(reaction))
      throw invalid([
        issue(
          ['reaction'],
          'invalid_reaction',
          { allowed: REACTIONS.join(', ') },
          this.#options.settings.messages,
        ),
      ])
    const found = await this.#comment(access, commentId)
    if (found.comment.removedAt !== undefined) throw new CommentsProblem('comments_deleted')
    if (reaction === undefined) await this.#options.store.unreact(found.comment.id, access.actor)
    else
      await this.#options.store.react(
        found.comment.id,
        access.actor,
        reaction as Reaction,
        this.#options.now(),
      )
    const summary = await this.#options.store.reactions([found.comment.id], access.actor)
    return view(found.comment, summary, access.actor)
  }

  /** The subject, if the reader may view it; the same 404 otherwise (see the module docs). */
  async #access(user: AuthUser | null, table: string, id: string): Promise<Access> {
    const actor = actorOf(user)
    if (user === null || actor === undefined) throw new CommentsProblem('comments_unauthenticated')
    const settings = this.#options.settings.subjects
    if (!Object.hasOwn(settings, table) || !KEY_TEXT.test(id))
      throw new CommentsProblem('comments_not_found')
    const model = settings[table]?.model ?? ''
    const load = this.#options.loaders(table)
    // No way to load it the app's way: never guess (the provider refuses this at boot).
    if (load === undefined) throw new CommentsProblem('comments_not_found')
    let record: object | undefined
    try {
      record = await load(id)
    } catch (error) {
      this.#loadFailed(table, error)
      throw new CommentsProblem('comments_not_found')
    }
    if (record === undefined || isTrashed(record)) throw new CommentsProblem('comments_not_found')
    // The thread belongs to the record's own key, never to the URL's spelling of it (`01`, an
    // upper-case UUID): one record, one thread.
    const key = keyText((record as { readonly id?: unknown }).id)
    if (key === undefined) throw new CommentsProblem('comments_not_found')
    const registry = this.#options.policies()
    if (!(await may(registry, model, 'view', user, record)))
      throw new CommentsProblem('comments_not_found')
    return { subject: { type: table, id: key }, record, model, registry, user, actor }
  }

  /** {@link #access} plus the `comment` ability (403 without it). */
  async #writable(user: AuthUser | null, table: string, id: string): Promise<Access> {
    const access = await this.#access(user, table, id)
    if (!(await this.#mayComment(access))) throw new CommentsProblem('comments_forbidden')
    return access
  }

  #mayComment(access: Access): Promise<boolean> {
    return may(access.registry, access.model, 'comment', access.user, access.record)
  }

  #mayModerate(access: Access): Promise<boolean> {
    const context: ModerationContext = {
      subjectType: access.subject.type,
      subjectId: access.subject.id,
      subject: access.record,
    }
    return may(
      access.registry,
      this.#options.settings.moderationPolicy,
      'moderate',
      access.user,
      context,
    )
  }

  async #comment(
    access: Access,
    commentId: string,
  ): Promise<{ readonly row: ModelRow; readonly comment: StoredComment }> {
    if (!COMMENT_ID.test(commentId)) throw new CommentsProblem('comments_not_found')
    const found = await this.#options.store.find(access.subject, commentId)
    if (found === undefined) throw new CommentsProblem('comments_not_found')
    return found
  }

  /** The checked body, its format and its resolved mentions (every issue at once). */
  async #content(
    access: Access,
    body: unknown,
    format: unknown,
  ): Promise<{
    readonly text: string
    readonly format: CommentFormat
    readonly mentions: readonly string[]
  }> {
    const settings = this.#options.settings
    const catalog = settings.messages
    const issues = []
    let text = ''
    if (body === undefined || body === null) issues.push(issue(['body'], 'required', {}, catalog))
    else if (typeof body !== 'string')
      issues.push(issue(['body'], 'invalid_type', { expected: 'string' }, catalog))
    else {
      const checked = checkBody(body, settings)
      if (checked.ok) text = checked.text
      else
        for (const problem of checked.issues)
          issues.push(issue(['body'], problem.code, problem.params ?? {}, catalog))
    }
    const chosen = format ?? 'text'
    if (!(settings.formats as readonly unknown[]).includes(chosen))
      issues.push(
        issue(['format'], 'invalid_format', { allowed: settings.formats.join(', ') }, catalog),
      )
    const ids =
      text === '' || !settings.mentions.enabled ? [] : mentionedIds(text, settings.mentions.max)
    if (ids.length > settings.mentions.max)
      issues.push(issue(['body'], 'too_many_mentions', { max: settings.mentions.max }, catalog))
    if (issues.length > 0) throw invalid(issues)
    return { text, format: chosen as CommentFormat, mentions: await this.#resolve(access, ids) }
  }

  async #resolve(access: Access, ids: readonly string[]): Promise<readonly string[]> {
    if (ids.length === 0) return []
    try {
      const resolved = await this.#options
        .resolver()
        .resolve(ids, { author: access.user, subject: access.subject })
      // A resolver may only narrow: never an id that wasn't in the body.
      return ids.filter((candidate) => resolved.includes(candidate))
    } catch (error) {
      this.#options.logger.warn('comments: the mention resolver failed', {
        error: error instanceof Error ? error.name : typeof error,
      })
      return []
    }
  }

  /** Notify the ids mentioned for the first time on this comment. */
  async #notify(comment: StoredComment, mentions: readonly string[]): Promise<void> {
    // Once MAX_NOTIFIED people were told about one comment, edits tell nobody else.
    const room = Math.max(0, MAX_NOTIFIED - comment.notified.length)
    const fresh = mentions.filter((id) => !comment.notified.includes(id)).slice(0, room)
    if (fresh.length === 0) return
    const found = await this.#options.store.find(comment.subject, comment.id)
    if (found !== undefined) await this.#options.store.markNotified(found.row, fresh)
    await this.#options.dispatcher.dispatch(comment, fresh, this.#options.tenant())
  }

  /** At most once a minute: a client can cause this at will (a key the engine can't compare). */
  #loadFailed(table: string, error: unknown): void {
    const now = Date.now()
    if (isTenantRequired(error) || now - this.#lastLoadWarning < 60_000) return
    this.#lastLoadWarning = now
    this.#options.logger.warn('comments: a subject could not be loaded', {
      table,
      error: error instanceof Error ? error.name : typeof error,
    })
  }
}

const EMPTY_SUMMARY: ReactionSummary = { counts: new Map(), mine: new Map() }

/**
 * A comment as served: a deleted one keeps its place (id, parent, author, times) and loses its
 * body, mentions and reactions.
 *
 * @example
 * view(comment, summary, { type: 'user', id: '7' })
 */
export function view(
  comment: StoredComment,
  summary: ReactionSummary,
  reader: ActorRef,
): CommentView {
  const deleted = comment.removedAt !== undefined
  return {
    id: comment.id,
    parent_id: comment.parentId ?? null,
    author: { ...comment.author },
    body: deleted ? null : comment.body,
    format: comment.format,
    mentions: deleted ? [] : [...comment.mentions],
    reactions: deleted ? {} : { ...(summary.counts.get(comment.id) ?? {}) },
    my_reaction: deleted ? null : (summary.mine.get(comment.id) ?? null),
    posted_at: new Date(comment.postedAt).toISOString(),
    edited_at: comment.editedAt === undefined ? null : new Date(comment.editedAt).toISOString(),
    deleted,
    deleted_by: comment.removedBy ?? null,
    own: sameActor(comment.author, reader),
  }
}

/**
 * The reader as an actor reference: its `type` (default `user`) and `id`; `undefined` when the
 * user has no usable id (treated as signed out: fail closed).
 *
 * @example
 * actorOf({ id: '7', type: 'user', roles: [], attrs: {} }) // { type: 'user', id: '7' }
 */
export function actorOf(user: AuthUser | null): ActorRef | undefined {
  if (user === null || typeof user !== 'object') return undefined
  const { id, type } = user as { readonly id?: unknown; readonly type?: unknown }
  const key = typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : id
  if (typeof key !== 'string' || !KEY_TEXT.test(key)) return undefined
  // No type at all is a user (an app's own user model); a type we can't store safely is refused,
  // never folded into 'user' (it would share a user's comments and rate limit).
  if (type === undefined) return { type: 'user', id: key }
  if (typeof type !== 'string' || !ACTOR_TYPE.test(type)) return undefined
  return { type, id: key }
}

function sameActor(a: ActorRef, b: ActorRef): boolean {
  return a.type === b.type && a.id === b.id
}

/** A comment id from JSON (a string or a positive integer), `undefined` when absent, `false` when invalid. */
function commentIdOf(value: unknown): string | undefined | false {
  if (value === undefined || value === null) return undefined
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof text === 'string' && COMMENT_ID.test(text) ? text : false
}

function isTrashed(record: object): boolean {
  const deletedAt = (record as { readonly deleted_at?: unknown }).deleted_at
  return deletedAt !== null && deletedAt !== undefined
}
