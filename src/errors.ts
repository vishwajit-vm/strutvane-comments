/**
 * The comments package's problem codes and its error class.
 *
 * Every problem the API answers with (RFC 9457, RFC-0003) carries a stable, lowercase
 * `snake_case` `code`; validation problems carry every issue at once. Messages come from the
 * catalog (`messages.ts`) and are built from our own validated values only: they never echo a
 * comment body, SQL or a stack trace.
 *
 * @module
 */
import type { ValidationIssue } from '@strutvane/framework/contracts'

/**
 * The stable problem codes.
 *
 * @example
 * const code: CommentsProblemCode = 'comments_not_found'
 */
export type CommentsProblemCode =
  | 'comments_invalid_config'
  | 'comments_unauthenticated'
  | 'comments_forbidden'
  | 'comments_not_found'
  | 'comments_validation_failed'
  | 'comments_invalid_query'
  | 'comments_unsupported_media_type'
  | 'comments_payload_too_large'
  | 'comments_rate_limited'
  | 'comments_deleted'
  | 'comments_tenant_required'
  | 'comments_unavailable'

/**
 * The HTTP status of each code.
 *
 * @example
 * PROBLEM_STATUS.comments_not_found // 404
 */
export const PROBLEM_STATUS: Readonly<Record<CommentsProblemCode, number>> = Object.freeze({
  comments_invalid_config: 500,
  comments_unauthenticated: 401,
  comments_forbidden: 403,
  comments_not_found: 404,
  comments_validation_failed: 422,
  comments_invalid_query: 400,
  comments_unsupported_media_type: 415,
  comments_payload_too_large: 413,
  comments_rate_limited: 429,
  comments_deleted: 409,
  comments_tenant_required: 403,
  comments_unavailable: 503,
})

/**
 * The short title of each code (RFC 9457 `title`).
 *
 * @example
 * PROBLEM_TITLES.comments_rate_limited // 'Too many requests'
 */
export const PROBLEM_TITLES: Readonly<Record<CommentsProblemCode, string>> = Object.freeze({
  comments_invalid_config: 'Comments are misconfigured',
  comments_unauthenticated: 'Unauthenticated',
  comments_forbidden: 'Forbidden',
  comments_not_found: 'Not found',
  comments_validation_failed: 'Validation failed',
  comments_invalid_query: 'Invalid query parameter',
  comments_unsupported_media_type: 'Unsupported media type',
  comments_payload_too_large: 'Payload too large',
  comments_rate_limited: 'Too many requests',
  comments_deleted: 'Comment deleted',
  comments_tenant_required: 'Team required',
  comments_unavailable: 'Comments unavailable',
})

/** Every code, for exhaustiveness tests and docs. */
export const COMMENTS_PROBLEM_CODES: readonly CommentsProblemCode[] = Object.freeze(
  Object.keys(PROBLEM_STATUS) as CommentsProblemCode[],
)

/**
 * A problem the comments package raises on purpose: a code, catalog parameters, and for
 * validation problems every issue.
 *
 * @example
 * throw new CommentsProblem('comments_not_found')
 * throw new CommentsProblem('comments_payload_too_large', { params: { max: 32768 } })
 */
export class CommentsProblem extends Error {
  override readonly name = 'CommentsProblem'
  /** The stable, lowercase code. */
  readonly code: CommentsProblemCode
  /** For `comments_validation_failed`: every issue found. */
  readonly issues: readonly ValidationIssue[]
  /** Catalog parameters for the detail message (names and limits only). */
  readonly params: Readonly<Record<string, string | number>>
  /** For `comments_rate_limited`: seconds to wait, sent as `Retry-After`. */
  readonly retryAfter: number | undefined

  constructor(
    code: CommentsProblemCode,
    options: {
      readonly issues?: readonly ValidationIssue[]
      readonly params?: Readonly<Record<string, string | number>>
      readonly retryAfter?: number
      /** The developer-facing message (logs, boot errors); never sent to clients. */
      readonly message?: string
      readonly cause?: unknown
    } = {},
  ) {
    super(
      options.message ?? code,
      options.cause === undefined ? undefined : { cause: options.cause },
    )
    this.code = code
    this.issues = options.issues ?? []
    this.params = options.params ?? {}
    this.retryAfter = options.retryAfter
  }

  /** The HTTP status for this problem. */
  get status(): number {
    return PROBLEM_STATUS[this.code]
  }
}

/**
 * Is `value` a {@link CommentsProblem}?
 *
 * @example
 * if (isCommentsProblem(error)) return problemResponse(error)
 */
export function isCommentsProblem(value: unknown): value is CommentsProblem {
  return value instanceof CommentsProblem
}

/**
 * Did the ORM refuse a statement because no tenant is active? Checked by name and code: the
 * framework has two `TenantRequiredError` classes (still on 0.5.8), so `instanceof` can't be used
 * (RFC §10 gap 7).
 *
 * @example
 * if (isTenantRequired(error)) throw new CommentsProblem('comments_not_found')
 */
export function isTenantRequired(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = (error as { readonly code?: unknown }).code
  return error.name === 'TenantRequiredError' || code === 'tenant_required'
}

/**
 * A configuration error, raised at boot with the setting named.
 *
 * @example
 * throw configError('subjects.invoices.model must be PascalCase')
 */
export function configError(detail: string): CommentsProblem {
  return new CommentsProblem('comments_invalid_config', {
    params: { detail },
    message: `config/comments.ts: ${detail}`,
  })
}
