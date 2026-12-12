/**
 * Every sentence the comments API sends, in one catalog (RFC-0003: messages come from catalogs,
 * never hard-coded). An app translates by passing a partial catalog over this one
 * (`messages` in `config/comments.ts`). Keys are stable; the last segment of a `comments.issue.*`
 * key is the issue `code` clients react to.
 *
 * Placeholders are `{name}`; a missing parameter stays visible as `{name}` rather than becoming
 * "undefined". No message ever contains submitted text: parameters are member names and limits
 * only, so a comment body can't come back in a problem.
 *
 * @module
 */

/** A message catalog: key → text with `{placeholders}`. */
export type MessageCatalog = Readonly<Record<string, string>>

/** The English catalog. */
export const COMMENTS_MESSAGES_EN: MessageCatalog = Object.freeze({
  'comments.problem.comments_invalid_config': 'The comments package is misconfigured: {detail}.',
  'comments.problem.comments_unauthenticated': 'Sign in to read or write comments.',
  'comments.problem.comments_forbidden': 'You may not do this here.',
  'comments.problem.comments_not_found': 'There is nothing here, or you may not see it.',
  'comments.problem.comments_validation_failed': 'The comment is not valid.',
  'comments.problem.comments_invalid_query': 'The query is not valid: {detail}.',
  'comments.problem.comments_unsupported_media_type':
    'Send the comment as JSON (Content-Type: application/json).',
  'comments.problem.comments_payload_too_large': 'The request is larger than {max} bytes.',
  'comments.problem.comments_rate_limited':
    'Too many comment requests. Wait a moment and try again.',
  'comments.problem.comments_deleted': 'This comment was deleted, so it can not be changed.',
  'comments.problem.comments_tenant_required': 'Comments are kept per team: open a team first.',
  'comments.problem.comments_unavailable':
    'Comments are not available right now. The error was logged.',
  'comments.issue.invalid_json': 'The request body is not valid JSON.',
  'comments.issue.not_an_object': 'The request body must be a JSON object.',
  'comments.issue.unknown_member': '"{member}" is not allowed here.',
  'comments.issue.required': '{attribute} is required.',
  'comments.issue.invalid_type': '{attribute} must be a {expected}.',
  'comments.issue.too_long': '{attribute} must be at most {max} characters.',
  'comments.issue.too_many_lines': '{attribute} must have at most {max} lines.',
  'comments.issue.invalid_characters':
    '{attribute} contains a control character or an invalid character.',
  'comments.issue.bidi_control':
    '{attribute} contains a character that reorders text (bidirectional control); remove it.',
  'comments.issue.invalid_format': '{attribute} must be one of: {allowed}.',
  'comments.issue.invalid_id': '{attribute} must be a comment id.',
  'comments.issue.invalid_parent': 'The comment to reply to does not exist here or was deleted.',
  'comments.issue.too_many_mentions': 'A comment may mention at most {max} people.',
  'comments.issue.invalid_reaction': '{attribute} must be one of: {allowed}.',
})

/**
 * Fill a message's `{placeholders}` from `catalog`, falling back to English, then to the key.
 *
 * @example
 * formatMessage('comments.issue.too_long', { attribute: 'body', max: 5000 })
 * // 'body must be at most 5000 characters.'
 */
export function formatMessage(
  key: string,
  params: Readonly<Record<string, string | number>> = {},
  catalog: MessageCatalog = COMMENTS_MESSAGES_EN,
): string {
  const template =
    (Object.hasOwn(catalog, key) ? catalog[key] : undefined) ??
    (Object.hasOwn(COMMENTS_MESSAGES_EN, key) ? COMMENTS_MESSAGES_EN[key] : undefined) ??
    key
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (whole, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : whole,
  )
}
