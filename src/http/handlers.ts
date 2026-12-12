/**
 * The route handlers of the comments API (RFC §8). They parse the request and call
 * {@link CommentsService}, which does every authorization check.
 *
 * **Order of checks:** signed in (`401`) → rate limit for writes (`429`, before any database work
 * or body parsing, so a flood costs a counter, not queries) → the body (`415`, `413`, `422`) →
 * the service (`404`, `403`, `409`, `422`).
 *
 * **Failure:** a `CommentsProblem` is its own answer; an ORM refusal for a missing tenant is
 * `403 comments_tenant_required`; anything else (a database outage, a missing table) is logged by
 * error name and code only (a message can quote data) and answered `503 comments_unavailable`.
 *
 * @module
 */
import type { HttpContext } from '@strutvane/framework'
import type { Logger } from '@strutvane/framework/contracts'
import { CommentsProblem, isCommentsProblem, isTenantRequired } from '../errors.ts'
import type { CommentLimiter, LimitKind } from '../limiter.ts'
import { actorOf, type CommentsService } from '../service.ts'
import type { CommentsSettings } from '../settings.ts'
import { DEFAULT_LIMIT, MAX_LIMIT } from '../store.ts'
import { invalid, readJsonObject, unknownMembers } from './request.ts'
import { json, problemResponse } from './respond.ts'

/**
 * What the handlers need.
 *
 * @example
 * createHandlers({ settings, service: () => service, limiter, logger })
 */
export interface HandlerOptions {
  readonly settings: CommentsSettings
  readonly service: () => CommentsService
  readonly limiter: CommentLimiter
  readonly logger: Logger
}

/**
 * The route handlers.
 *
 * @example
 * router.get('/{subjectType}/{subjectId}', (ctx) => handlers.thread(ctx))
 */
export interface CommentHandlers {
  thread(ctx: HttpContext): Promise<Response>
  post(ctx: HttpContext): Promise<Response>
  edit(ctx: HttpContext): Promise<Response>
  remove(ctx: HttpContext): Promise<Response>
  react(ctx: HttpContext): Promise<Response>
  unreact(ctx: HttpContext): Promise<Response>
}

const CURSOR = /^[1-9][0-9]{0,15}$/

/**
 * Build the handlers (see the module docs).
 *
 * @example
 * const handlers = createHandlers(options)
 */
export function createHandlers(options: HandlerOptions): CommentHandlers {
  const catalog = options.settings.messages

  const serve = async (work: () => Promise<Response>): Promise<Response> => {
    try {
      return await work()
    } catch (error) {
      if (isCommentsProblem(error)) return problemResponse(error, catalog)
      if (isTenantRequired(error))
        return problemResponse(new CommentsProblem('comments_tenant_required'), catalog)
      const code = (error as { readonly code?: unknown } | null)?.code
      options.logger.warn('comments: a request failed', {
        error: error instanceof Error ? error.name : typeof error,
        code: typeof code === 'string' ? code : null,
      })
      return problemResponse(new CommentsProblem('comments_unavailable'), catalog)
    }
  }

  /** 401 for guests, then the actor's rate limit. */
  const limit = async (ctx: HttpContext, kind: LimitKind): Promise<void> => {
    const actor = actorOf(ctx.user)
    if (actor === undefined) throw new CommentsProblem('comments_unauthenticated')
    const result = await options.limiter.hit(kind, actor)
    if (!result.ok)
      throw new CommentsProblem('comments_rate_limited', { retryAfter: result.retryAfter })
  }

  /** The JSON body with only `allowed` members (every unknown member is an issue). */
  const body = async (
    ctx: HttpContext,
    allowed: readonly string[],
  ): Promise<Readonly<Record<string, unknown>>> => {
    const input = await readJsonObject(ctx.request, options.settings.maxBodyBytes, catalog)
    const unknown = unknownMembers(input, allowed, catalog)
    if (unknown.length > 0) throw invalid(unknown)
    return input
  }

  const member = (input: Readonly<Record<string, unknown>>, name: string): unknown =>
    Object.hasOwn(input, name) ? input[name] : undefined

  return {
    thread: (ctx) =>
      serve(async () => {
        if (actorOf(ctx.user) === undefined) throw new CommentsProblem('comments_unauthenticated')
        const page = parsePage(ctx.query)
        const thread = await options
          .service()
          .thread(ctx.user, ctx.param('subjectType'), ctx.param('subjectId'), page)
        return json(200, thread)
      }),
    post: (ctx) =>
      serve(async () => {
        await limit(ctx, 'writes')
        const input = await body(ctx, ['body', 'parent_id', 'format'])
        const comment = await options
          .service()
          .post(ctx.user, ctx.param('subjectType'), ctx.param('subjectId'), {
            body: member(input, 'body'),
            parentId: member(input, 'parent_id'),
            format: member(input, 'format'),
          })
        return json(201, { data: comment })
      }),
    edit: (ctx) =>
      serve(async () => {
        await limit(ctx, 'writes')
        const input = await body(ctx, ['body', 'format'])
        const comment = await options
          .service()
          .edit(
            ctx.user,
            ctx.param('subjectType'),
            ctx.param('subjectId'),
            ctx.param('commentId'),
            { body: member(input, 'body'), format: member(input, 'format') },
          )
        return json(200, { data: comment })
      }),
    remove: (ctx) =>
      serve(async () => {
        await limit(ctx, 'writes')
        await options
          .service()
          .remove(
            ctx.user,
            ctx.param('subjectType'),
            ctx.param('subjectId'),
            ctx.param('commentId'),
          )
        return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
      }),
    react: (ctx) =>
      serve(async () => {
        await limit(ctx, 'reactions')
        const input = await body(ctx, ['reaction'])
        const reaction = member(input, 'reaction')
        const comment = await options.service().react(
          ctx.user,
          ctx.param('subjectType'),
          ctx.param('subjectId'),
          ctx.param('commentId'),
          // A missing reaction is "invalid", never "clear": DELETE clears.
          reaction === undefined ? null : reaction,
        )
        return json(200, { data: comment })
      }),
    unreact: (ctx) =>
      serve(async () => {
        await limit(ctx, 'reactions')
        const comment = await options
          .service()
          .react(
            ctx.user,
            ctx.param('subjectType'),
            ctx.param('subjectId'),
            ctx.param('commentId'),
            undefined,
          )
        return json(200, { data: comment })
      }),
  }
}

/**
 * The thread's query string: `cursor` and `limit` only, each once; anything else is
 * `400 comments_invalid_query`, so a typo never silently changes a page.
 *
 * @example
 * parsePage(new URLSearchParams('limit=20')) // { cursor: undefined, limit: 20 }
 */
export function parsePage(params: URLSearchParams): {
  readonly cursor: string | undefined
  readonly limit: number
} {
  const seen = new Set<string>()
  for (const name of params.keys()) {
    if (name !== 'cursor' && name !== 'limit') bad('only cursor and limit are allowed')
    if (seen.has(name)) bad(`${name} may be given once`)
    seen.add(name)
  }
  const cursor = params.get('cursor') ?? undefined
  if (cursor !== undefined && !CURSOR.test(cursor))
    bad('cursor must be the next_cursor of a previous page')
  const raw = params.get('limit')
  let limit = DEFAULT_LIMIT
  if (raw !== null) {
    if (!/^[0-9]{1,3}$/.test(raw) || Number(raw) < 1 || Number(raw) > MAX_LIMIT)
      bad(`limit must be a whole number from 1 to ${MAX_LIMIT}`)
    limit = Number(raw)
  }
  return { cursor, limit }
}

function bad(detail: string): never {
  throw new CommentsProblem('comments_invalid_query', { params: { detail } })
}
