/**
 * Mention resolution (RFC §6): which `<@id>` tokens of a body become mentions.
 *
 * **The enumeration guard.** A resolver returns only the ids the author may mention; everything
 * else is dropped **silently**, and the comment is saved either way. A user who doesn't exist, a
 * user of another team and a user the author may not see all look exactly the same to the
 * author, so mentions can't be used to probe the user table.
 *
 * The default resolver asks the app's user policy. An app (or a package such as auth) may bind
 * {@link MentionResolverToken} to its own resolver.
 *
 * @module
 */
import type { AuthUser, PolicyRegistry } from '@strutvane/framework'
import { type Token, token } from '@strutvane/framework/core'
import { keyText } from './names.ts'
import { may } from './policy.ts'
import type { MentionSettings } from './settings.ts'
import type { SubjectRef } from './store.ts'

/**
 * What a resolver is told about the comment being written.
 *
 * @example
 * const context: MentionContext = { author: ctx.user, subject: { type: 'invoices', id: '42' } }
 */
export interface MentionContext {
  /** The author, as the request's user. */
  readonly author: AuthUser
  /** The record the comment is on. */
  readonly subject: SubjectRef
}

/**
 * Turns candidate ids into the ids the author may mention.
 *
 * @example
 * const resolver: MentionResolver = { resolve: async (ids) => ids.filter((id) => teammates.has(id)) }
 */
export interface MentionResolver {
  /**
   * The subset of `ids` (distinct, at most `mentions.max`) the author may mention, in any order.
   * Must not throw for ids that don't exist; a throw is treated as "none".
   */
  resolve(ids: readonly string[], context: MentionContext): Promise<readonly string[]>
}

/**
 * The resolver the provider binds (an app may bind its own before boot).
 *
 * @example
 * app.container.value(MentionResolverToken, { resolve: async (ids) => [] })
 */
export const MentionResolverToken: Token<MentionResolver> = token<MentionResolver>(
  'strutvane.comments.mention-resolver',
)

/**
 * The default resolver: each id is loaded with `load` (the app's own user model through its
 * `SubjectResolverToken`, or plain rows of the users table when `mentions.plainRows` is on), and
 * the user model's policy is asked `settings.ability` with the author as the user and the
 * mentioned user as the record. Only a literal `true` keeps an id; a load that fails or finds
 * nothing drops it, exactly like a refusal. At most `mentions.max` loads per comment.
 *
 * @example
 * const resolver = policyMentionResolver(settings.mentions, () => registry, (id) => User.find(id))
 */
export function policyMentionResolver(
  settings: MentionSettings,
  policies: () => PolicyRegistry,
  load: (id: string) => Promise<object | undefined>,
): MentionResolver {
  return {
    async resolve(ids, context) {
      const registry = policies()
      const allowed: string[] = []
      for (const id of ids) {
        let user: object | undefined
        try {
          user = await load(id)
        } catch {
          user = undefined
        }
        if (user === undefined) continue
        // The record must be the user the token named (a resolver can't swap in someone else).
        if (keyText((user as { readonly id?: unknown }).id) !== id) continue
        if (await may(registry, settings.model, settings.ability, context.author, user))
          allowed.push(id)
      }
      return allowed
    },
  }
}

/**
 * A resolver that resolves nothing: used when the app gave no way to load users the app's way
 * (no `SubjectResolverToken` for the users table and `mentions.plainRows` off). Mentions then stay
 * plain text; the provider warns at boot.
 *
 * @example
 * await noMentions.resolve(['7'], context) // []
 */
export const noMentions: MentionResolver = Object.freeze({ resolve: async () => [] })
