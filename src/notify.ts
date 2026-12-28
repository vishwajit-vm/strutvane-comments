/**
 * Telling people they were mentioned (RFC §6), after the comment is committed:
 *
 * 1. a `comments.mentioned` domain event on the app's event bus, with the tenant and the author;
 * 2. when `notifications.mentions` is on, the framework's `comment-mentioned` notification over
 *    `notifications.via` (default the in-app bell), to each user as `{ type: <bell user type>, id }`.
 *
 * **Pointers, never the body.** The package can't ask the subject's policy on behalf of the
 * mentioned user (the framework can't build an `AuthUser` for a user id: RFC §10 gap 3), so the
 * notification carries the comment id, the record and the author, and reading the text still
 * needs `view` on the record.
 *
 * **Never fails the comment.** Delivery errors are logged by name and code (never the message,
 * which can quote data) and swallowed: the comment is already saved.
 *
 * @module
 */
import {
  type DefinedNotification,
  defineNotification,
  MailNotification,
  type NotificationManager,
  notifiable,
} from '@strutvane/framework'
import type { Logger } from '@strutvane/framework/contracts'
import type { NotificationSettings } from './settings.ts'
import type { StoredComment } from './store.ts'

/** The domain event emitted for new mentions. */
export const MENTIONED_EVENT = 'comments.mentioned'

/** The notification type (stored in the notifications table, used by the queue). */
export const MENTION_NOTIFICATION_TYPE = 'comment-mentioned'

/** At most this many mention notifications per user per hour (the framework skips the rest). */
export const MENTION_RATE_LIMIT: { readonly max: number; readonly perSeconds: number } =
  Object.freeze({
    max: 20,
    perSeconds: 3_600,
  })

/**
 * The payload of {@link MENTIONED_EVENT}.
 *
 * @example
 * const payload: MentionedPayload = { commentId: '12', subjectType: 'invoices', subjectId: '42', author: { type: 'user', id: '7' }, userIds: ['9'] }
 */
export interface MentionedPayload {
  readonly commentId: string
  readonly subjectType: string
  readonly subjectId: string
  readonly author: { readonly type: string; readonly id: string }
  readonly userIds: readonly string[]
}

/**
 * The notification's data: pointers only (see the module docs).
 *
 * @example
 * const data: MentionData = { comment_id: '12', subject_type: 'invoices', subject_id: '42', author_type: 'user', author_id: '7' }
 */
export interface MentionData {
  readonly [key: string]: string
  readonly comment_id: string
  readonly subject_type: string
  readonly subject_id: string
  readonly author_type: string
  readonly author_id: string
}

/**
 * The `comment-mentioned` notification class for the given channels. `database` and `broadcast`
 * get the pointers; `mail` gets a fixed sentence naming the record (no body, no link: the
 * package doesn't know the UI's URLs).
 *
 * @example
 * const CommentMentioned = mentionNotification(['database'])
 * await notify(user, CommentMentioned.with(data))
 */
export function mentionNotification(
  via: readonly string[],
): DefinedNotification<Record<string, string>> {
  return defineNotification<Record<string, string>>({
    type: MENTION_NOTIFICATION_TYPE,
    via: () => via,
    rateLimit: MENTION_RATE_LIMIT,
    toDatabase: (_notifiable, data) => ({ ...data }),
    toBroadcast: (_notifiable, data) => ({ data: { ...data } }),
    toMail: (_notifiable, data) =>
      new MailNotification()
        .subject('You were mentioned in a comment')
        .line(
          `Someone mentioned you in a comment on ${data['subject_type'] ?? 'a record'} ${data['subject_id'] ?? ''}.`,
        )
        .line('Open the record in the app to read it.'),
  })
}

/** The event-bus member this module uses. */
export interface MentionBus {
  emit(
    type: string,
    payload: unknown,
    options?: {
      readonly tenantId?: string
      readonly actor?: { readonly id: string; readonly type: 'user' | 'service' | 'system' }
    },
  ): Promise<unknown>
  listenerCount(type: string): number
}

/**
 * What {@link createMentionDispatcher} needs.
 *
 * @example
 * createMentionDispatcher({ settings, bus: () => bus, notifications: () => manager, userType: () => 'users', logger })
 */
export interface MentionDispatcherOptions {
  readonly settings: NotificationSettings
  readonly bus: () => MentionBus
  /** The app's notification manager, or `undefined` when the app has none. */
  readonly notifications: () => NotificationManager | undefined
  /** The notifiable type of a user (the bell's `userType`, default `users`). */
  readonly userType: () => string
  readonly logger: Logger
}

/**
 * Sends mention events and notifications.
 *
 * @example
 * await dispatcher.dispatch(comment, ['9'], tenantId)
 */
export interface MentionDispatcher {
  dispatch(
    comment: StoredComment,
    userIds: readonly string[],
    tenantId: string | undefined,
  ): Promise<void>
}

/**
 * Build the dispatcher (see the module docs).
 *
 * @example
 * const dispatcher = createMentionDispatcher(options)
 */
export function createMentionDispatcher(options: MentionDispatcherOptions): MentionDispatcher {
  let notification: DefinedNotification<Record<string, string>> | undefined
  return {
    async dispatch(comment, userIds, tenantId) {
      // Never notify the author about mentioning themselves.
      const ids = userIds.filter(
        (id) => !(comment.author.type === 'user' && comment.author.id === id),
      )
      if (ids.length === 0) return
      const actor = actorStamp(comment.author)
      try {
        const bus = options.bus()
        if (bus.listenerCount(MENTIONED_EVENT) > 0) {
          const payload: MentionedPayload = {
            commentId: comment.id,
            subjectType: comment.subject.type,
            subjectId: comment.subject.id,
            author: { ...comment.author },
            userIds: ids,
          }
          await bus.emit(MENTIONED_EVENT, payload, {
            ...(tenantId === undefined ? {} : { tenantId }),
            ...(actor === undefined ? {} : { actor }),
          })
        }
      } catch (error) {
        warn(options.logger, 'comments: a mention event listener failed', error)
      }
      if (!options.settings.mentions) return
      try {
        const manager = options.notifications()
        if (manager === undefined) return
        notification ??= mentionNotification(options.settings.via)
        const type = options.userType()
        await manager.send(
          ids.map((id) => notifiable({ type, id })),
          notification.with({
            comment_id: comment.id,
            subject_type: comment.subject.type,
            subject_id: comment.subject.id,
            author_type: comment.author.type,
            author_id: comment.author.id,
          }),
        )
      } catch (error) {
        warn(options.logger, 'comments: a mention notification failed', error)
      }
    },
  }
}

function actorStamp(author: {
  readonly type: string
  readonly id: string
}): { readonly id: string; readonly type: 'user' | 'service' | 'system' } | undefined {
  const type = author.type
  return type === 'user' || type === 'service' || type === 'system'
    ? { id: author.id, type }
    : undefined
}

/** Name and code only: a message can quote data (a body, an address). */
function warn(logger: Logger, message: string, error: unknown): void {
  const code = (error as { readonly code?: unknown } | null)?.code
  logger.warn(message, {
    error: error instanceof Error ? error.name : typeof error,
    code: typeof code === 'string' ? code : null,
  })
}
