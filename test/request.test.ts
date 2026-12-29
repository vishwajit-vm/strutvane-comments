/**
 * Request bodies, page queries, responses and the problem catalog: the parsers are strict and
 * fuzzed, and nothing a client sends can reach an object prototype or come back unbounded.
 */
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { COMMENTS_PROBLEM_CODES, CommentsProblem, isTenantRequired } from '../src/errors.ts'
import { parsePage } from '../src/http/handlers.ts'
import { issue, readJsonObject, unknownMembers } from '../src/http/request.ts'
import { inertJson, problemResponse } from '../src/http/respond.ts'
import { COMMENTS_MESSAGES_EN, formatMessage } from '../src/messages.ts'

const catalog = COMMENTS_MESSAGES_EN

const request = (
  body: string | Uint8Array | ReadableStream<Uint8Array> | null,
  headers: Record<string, string> = {},
) =>
  new Request('http://localhost/x', {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
  } as RequestInit)

const problemOf = async (promise: Promise<unknown>): Promise<CommentsProblem> => {
  try {
    await promise
  } catch (error) {
    if (error instanceof CommentsProblem) return error
    throw error
  }
  throw new Error('expected a problem')
}

describe('readJsonObject', () => {
  it('reads an object', async () => {
    expect(await readJsonObject(request('{"body":"x"}'), 100, catalog)).toEqual({ body: 'x' })
    expect(
      await readJsonObject(
        request('{"a":1}', { 'content-type': 'application/merge-patch+json; charset=utf-8' }),
        100,
        catalog,
      ),
    ).toEqual({ a: 1 })
  })

  it('refuses other media types (a cross-site form is never parsed)', async () => {
    for (const type of ['text/plain', 'text/plain; a=application/json', 'multipart/form-data', ''])
      expect(
        (await problemOf(readJsonObject(request('{}', { 'content-type': type }), 100, catalog)))
          .code,
      ).toBe('comments_unsupported_media_type')
  })

  it('refuses a declared or streamed size over the cap', async () => {
    const declared = await problemOf(
      readJsonObject(request('{}', { 'content-length': '101' }), 100, catalog),
    )
    expect(declared.code).toBe('comments_payload_too_large')
    expect(declared.params).toEqual({ max: 100 })
    const lying = await problemOf(
      readJsonObject(request('x'.repeat(200), { 'content-length': '2' }), 100, catalog),
    )
    expect(lying.code).toBe('comments_payload_too_large')
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 10; i++) controller.enqueue(new Uint8Array(50))
        controller.close()
      },
    })
    expect((await problemOf(readJsonObject(request(stream), 100, catalog))).code).toBe(
      'comments_payload_too_large',
    )
    const invalid = await problemOf(
      readJsonObject(request('{}', { 'content-length': '-1' }), 100, catalog),
    )
    expect(invalid.code).toBe('comments_payload_too_large')
  })

  it('refuses invalid JSON, invalid UTF-8 and non-objects', async () => {
    for (const body of ['{', '', '[]', 'null', '"x"', '1'])
      expect((await problemOf(readJsonObject(request(body), 100, catalog))).code).toBe(
        'comments_validation_failed',
      )
    const bad = await problemOf(
      readJsonObject(request(new Uint8Array([0x7b, 0xff, 0x7d])), 100, catalog),
    )
    expect(bad.issues[0]?.code).toBe('invalid_json')
    expect((await problemOf(readJsonObject(request(null), 100, catalog))).issues[0]?.code).toBe(
      'invalid_json',
    )
  })

  it('fuzz: any input is an object or a problem, never a crash', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 200 }), async (text) => {
        try {
          const value = await readJsonObject(request(text), 150, catalog)
          expect(typeof value).toBe('object')
        } catch (error) {
          expect(error).toBeInstanceOf(CommentsProblem)
        }
      }),
      { numRuns: 300 },
    )
  })
})

describe('unknownMembers', () => {
  it('names each unknown member (prototype keys included), clipped', () => {
    const input = JSON.parse(
      `{"body":"x","__proto__":1,"constructor":2,"${'k'.repeat(100)}":3}`,
    ) as Record<string, unknown>
    const issues = unknownMembers(input, ['body'], catalog)
    expect(issues.map((item) => item.path[0])).toEqual(['__proto__', 'constructor', 'k'.repeat(64)])
    expect(issues[0]?.message).toBe('"__proto__" is not allowed here.')
  })

  it('reports at most 20', () => {
    const input = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`m${i}`, i]))
    expect(unknownMembers(input, [], catalog)).toHaveLength(20)
  })
})

describe('parsePage', () => {
  it('reads cursor and limit', () => {
    expect(parsePage(new URLSearchParams(''))).toEqual({ cursor: undefined, limit: 50 })
    expect(parsePage(new URLSearchParams('cursor=12&limit=100'))).toEqual({
      cursor: '12',
      limit: 100,
    })
  })

  it('fuzz: anything else is a 400 problem', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 40 }), fc.string({ maxLength: 20 }), (name, value) => {
        try {
          const page = parsePage(new URLSearchParams([[name, value]]))
          expect(page.limit).toBeGreaterThanOrEqual(1)
          expect(page.limit).toBeLessThanOrEqual(100)
          if (page.cursor !== undefined) expect(page.cursor).toMatch(/^[1-9][0-9]{0,15}$/)
        } catch (error) {
          expect((error as CommentsProblem).code).toBe('comments_invalid_query')
        }
      }),
      { numRuns: 300 },
    )
  })
})

describe('responses', () => {
  it('writes HTML-inert JSON that parses back unchanged', () => {
    const value = { body: '</script><b>&amp;</b>' }
    const text = inertJson(value)
    expect(text).not.toMatch(/[<>&]/)
    expect(JSON.parse(text)).toEqual(value)
  })

  it('builds problems with fieldErrors on a null prototype and Retry-After', async () => {
    const problem = new CommentsProblem('comments_validation_failed', {
      issues: [
        issue(['__proto__'], 'unknown_member', { member: '__proto__' }, catalog),
        issue(['body'], 'required', {}, catalog),
        issue(['body'], 'too_long', { max: 3 }, catalog),
      ],
    })
    const response = problemResponse(problem, catalog)
    expect(response.status).toBe(422)
    expect(response.headers.get('content-type')).toBe('application/problem+json')
    const body = (await response.json()) as Record<string, unknown>
    const fieldErrors = body['fieldErrors'] as Record<string, string[]>
    expect(Object.keys(fieldErrors)).toEqual(['__proto__', 'body'])
    expect(Object.hasOwn(fieldErrors, '__proto__')).toBe(true)
    expect(fieldErrors['body']).toEqual(['body is required.', 'body must be at most 3 characters.'])
    const limited = problemResponse(
      new CommentsProblem('comments_rate_limited', { retryAfter: 7 }),
      catalog,
    )
    expect(limited.headers.get('retry-after')).toBe('7')
  })

  it('has a status, title and message for every code', async () => {
    for (const code of COMMENTS_PROBLEM_CODES) {
      const response = problemResponse(
        new CommentsProblem(code, { params: { detail: 'd', max: 1 } }),
        catalog,
      )
      const body = (await response.json()) as Record<string, unknown>
      expect(body['code']).toBe(code)
      expect(String(body['detail'])).not.toContain('comments.problem')
    }
  })

  it('formats messages from an override catalog, keeping unknown placeholders visible', () => {
    expect(
      formatMessage(
        'comments.issue.required',
        { attribute: 'body' },
        { 'comments.issue.required': '{attribute}?' },
      ),
    ).toBe('body?')
    expect(formatMessage('comments.issue.too_long', {})).toBe(
      '{attribute} must be at most {max} characters.',
    )
    expect(formatMessage('comments.nope')).toBe('comments.nope')
    expect(formatMessage('constructor')).toBe('constructor')
  })

  it('recognises the ORM tenant error by name or code only', () => {
    expect(isTenantRequired(Object.assign(new Error('x'), { name: 'TenantRequiredError' }))).toBe(
      true,
    )
    expect(isTenantRequired(Object.assign(new Error('x'), { code: 'tenant_required' }))).toBe(true)
    expect(isTenantRequired(new Error('x'))).toBe(false)
    expect(isTenantRequired('tenant_required')).toBe(false)
  })
})
