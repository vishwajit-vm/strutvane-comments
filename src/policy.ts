/**
 * Who may do what: the app's policies decide, through the framework's `PolicyRegistry`, and every
 * doubt denies (blueprint §5.2, ADR-0008's spirit: only a literal `true` allows; a missing policy
 * or method denies, and so does a policy that throws).
 *
 * - **Read a thread:** `view(user, subject)` on the subject model's policy.
 * - **Write** (post, reply, edit own, delete own, react): `view` **and** `comment(user, subject)`.
 * - **Moderate** (delete anyone's comment): `view` and `moderate(user, context)` on the policy
 *   target `Comment` (`app/policies/comment.policy.ts`).
 * - **Mention a user:** the user model's policy, `mentions.ability` (default `view`), with the
 *   author as the user and the mentioned user's row as the record.
 *
 * @module
 */
import type { AuthUser, PolicyRegistry } from '@strutvane/framework'

/**
 * What a moderation policy is asked about: the thread, never a single comment (a moderator
 * moderates a record's discussion).
 *
 * @example
 * // app/policies/comment.policy.ts
 * moderate(user: AuthUser | null, context: ModerationContext) { return context.subjectType === 'tickets' && isSupport(user) }
 */
export interface ModerationContext {
  readonly subjectType: string
  readonly subjectId: string
  /** The subject record, as loaded for the request. */
  readonly subject: object
}

/**
 * May `user` do `ability` to `record` under the policy of `modelName`? No policy, no method, an
 * answer other than `true`, or an error: no.
 *
 * @example
 * await may(registry, 'Invoice', 'comment', ctx.user, invoice)
 */
export async function may(
  registry: PolicyRegistry,
  modelName: string,
  ability: string,
  user: AuthUser | null,
  record: object,
): Promise<boolean> {
  try {
    return (await registry.allows({ name: modelName }, ability, user, record)) === true
  } catch {
    return false
  }
}
