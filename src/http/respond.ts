/**
 * Response helpers: every answer is JSON, `no-store` (a thread is never cached by a browser or a
 * proxy), with defensive headers; problems follow RFC 9457 with the package's stable codes.
 *
 * **HTML-inert JSON:** `<`, `>` and `&` are written as `<`, `>` and `&`. JSON
 * parsers read them back unchanged, but a client that pastes a response into an HTML page (or a
 * browser that sniffs it, despite `nosniff`) never sees a tag in a comment body.
 *
 * @module
 */
import { PROBLEM_CONTENT_TYPE, type Problem } from '@strutvane/framework/contracts'
import { type CommentsProblem, PROBLEM_TITLES } from '../errors.ts'
import { formatMessage, type MessageCatalog } from '../messages.ts'

/** Headers on every answer. */
export const BASE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'x-frame-options': 'DENY',
  'cross-origin-resource-policy': 'same-origin',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
})

/** The most issues one problem carries. */
export const MAX_ISSUES = 20

/**
 * `value` as JSON with `<`, `>` and `&` escaped (see the module docs).
 *
 * @example
 * inertJson({ body: '<b>' }) // '{"body":"\\u003cb\\u003e"}'
 */
export function inertJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
}

/**
 * A JSON answer.
 *
 * @example
 * json(200, { data: [] })
 */
export function json(status: number, value: unknown): Response {
  return new Response(inertJson(value), {
    status,
    headers: { ...BASE_HEADERS, 'content-type': 'application/json; charset=utf-8' },
  })
}

/**
 * The problem+json answer for `problem`, its detail from the catalog, every issue (bounded) and
 * `fieldErrors` on a null-prototype object (a client's member name, `__proto__` say, must not
 * read or write `Object.prototype`).
 *
 * @example
 * problemResponse(new CommentsProblem('comments_not_found'), catalog)
 */
export function problemResponse(problem: CommentsProblem, catalog: MessageCatalog): Response {
  const issues = problem.issues.slice(0, MAX_ISSUES)
  const fieldErrors = Object.create(null) as Record<string, string[]>
  for (const item of issues) {
    const list = Object.hasOwn(fieldErrors, item.field) ? (fieldErrors[item.field] ?? []) : []
    list.push(item.message)
    fieldErrors[item.field] = list
  }
  const body: Problem = {
    type: 'about:blank',
    title: PROBLEM_TITLES[problem.code],
    status: problem.status,
    code: problem.code,
    detail: formatMessage(`comments.problem.${problem.code}`, problem.params, catalog),
    ...(issues.length === 0 ? {} : { issues, fieldErrors }),
  }
  const headers: Record<string, string> = { ...BASE_HEADERS, 'content-type': PROBLEM_CONTENT_TYPE }
  if (problem.retryAfter !== undefined) headers['retry-after'] = String(problem.retryAfter)
  return new Response(inertJson(body), { status: problem.status, headers })
}
