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
import { keyText, keyValue } from './names.ts'
import { type ModelRow, type RowModel, rowModel } from './orm.ts'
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
 * The default resolver: each id is loaded from the users table through the ORM, and the user
 * model's policy is asked `settings.ability` with the author as the user and the mentioned user's
 * row as the record. Only a literal `true` keeps an id.
 *
 * Integer-looking ids and the others are looked up in two queries, each allowed to fail on its own:
 * PostgreSQL refuses to compare an integer key with text, and such an id can't exist anyway.
 *
 * @example
 * const resolver = policyMentionResolver(settings.mentions, () => app.make(PolicyRegistryToken))
 */
export function policyMentionResolver(
  settings: MentionSettings,
  policies: () => PolicyRegistry,
  users: RowModel = rowModel(settings.table),
): MentionResolver {
  return {
    async resolve(ids, context) {
      if (ids.length === 0) return []
      const numeric = ids.filter((id) => typeof keyValue(id) === 'number')
      const other = ids.filter((id) => typeof keyValue(id) !== 'number')
      const rows = [...(await load(users, numeric.map(keyValue))), ...(await load(users, other))]
      const registry = policies()
      const allowed = new Set<string>()
      for (const row of rows) {
        const id = keyText(row['id'])
        if (id === undefined || !ids.includes(id)) continue
        if (await may(registry, settings.model, settings.ability, context.author, row))
          allowed.add(id)
      }
      return ids.filter((id) => allowed.has(id))
    },
  }
}

async function load(users: RowModel, keys: readonly unknown[]): Promise<ModelRow[]> {
  if (keys.length === 0) return []
  try {
    return await users.query().whereIn('id', keys).get()
  } catch {
    return []
  }
}
