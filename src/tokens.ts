/**
 * The container token the provider binds, in its own module so app code and the provider can both
 * use it without importing each other.
 *
 * @module
 */
import { type Token, token } from '@strutvane/framework/core'
import type { CommentsService } from './service.ts'

/**
 * The running app's comment service (bound at boot when comments are enabled). It applies the same
 * authorization as the HTTP API to the user it is given.
 *
 * @example
 * await app.make(CommentsToken).post(user, 'invoices', '42', { body: 'Approved' })
 */
export const CommentsToken: Token<CommentsService> = token<CommentsService>(
  'strutvane.comments.service',
)
