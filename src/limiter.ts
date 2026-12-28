/**
 * Per-actor rate limits for comment writes and reactions (RFC §8), on the framework's
 * `RateLimitStoreToken` store: the same counters the `throttle` middleware uses, shared across
 * servers when the app binds a shared store (Redis), in memory otherwise.
 *
 * **Bypass-resistant by construction:** the key is the actor's type and id only (never the tenant,
 * the subject or the address), so switching teams, records or IPs doesn't reset it; and the
 * counter is incremented **before** it is compared, so a parallel burst can't all see a count
 * under the limit.
 *
 * @module
 */
import type { CacheStore } from '@strutvane/framework'
import type { ActorRef } from './store.ts'

/** The two limited kinds of request. */
export type LimitKind = 'writes' | 'reactions'

/**
 * The outcome of one request.
 *
 * @example
 * const result: LimitResult = { ok: false, retryAfter: 42 }
 */
export type LimitResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly retryAfter: number }

/**
 * A rate limiter over per-minute budgets.
 *
 * @example
 * const result = await limiter.hit('writes', { type: 'user', id: '7' })
 */
export interface CommentLimiter {
  hit(kind: LimitKind, actor: ActorRef): Promise<LimitResult>
}

const WINDOW_SECONDS = 60

/**
 * A limiter allowing `budgets[kind]` requests per actor per minute, counted in `store`.
 *
 * @example
 * const limiter = createLimiter(() => app.make(RateLimitStoreToken), { writes: 30, reactions: 60 })
 */
export function createLimiter(
  store: () => CacheStore,
  budgets: Readonly<Record<LimitKind, number>>,
): CommentLimiter {
  return {
    async hit(kind, actor) {
      const bucket = `comments:${kind}:${actor.type}:${actor.id}`
      const counters = store()
      const count = await counters.increment(bucket, 1, WINDOW_SECONDS)
      if (count <= budgets[kind]) return { ok: true }
      const ttl = await counters.ttl(bucket)
      return { ok: false, retryAfter: Math.max(1, Math.ceil(ttl ?? WINDOW_SECONDS)) }
    },
  }
}
