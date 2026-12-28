/**
 * The comments API through a real booted Application and a real database: threads, replies,
 * edits, deletes, moderation, reactions, mentions, limits, and the attack-style suites of the
 * threat model (RFC §13).
 */
import { sql, unsafeRaw } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import { actor, commentsApp, type EngineName, TENANT_A, TENANT_B } from './helpers/app.ts'

const OWNER = actor('1', [])
const MEMBER = actor('2')
const AUDITOR = actor('3', ['auditor'])
const STRANGER = actor('4', [])
const MODERATOR = actor('5', ['member', 'moderator'])

async function seeded(options: Parameters<typeof commentsApp>[0] = {}) {
  const fx = await commentsApp(options)
  const tenancy = options.tenancy === true
  await fx.create('invoices', { number: 'INV-1', owner_id: '1' }, tenancy ? TENANT_A : undefined)
  for (const [name, team] of [
    ['Ada', 'red'],
    ['Bo', 'red'],
    ['Cy', 'red'],
    ['Di', 'blue'],
    ['Ed', 'red'],
  ])
    await fx.create('users', { name, team })
  return fx
}

const post = (
  fx: Awaited<ReturnType<typeof seeded>>,
  who: ReturnType<typeof actor>,
  body: unknown,
  path = '/api/comments/invoices/1',
) => fx.json('POST', path, { actor: who, body })

describe.each<EngineName>(['sqlite', 'pglite'])('threads (%s)', (engine) => {
  it('posts, replies (one level), edits, deletes and reads a thread in order', async () => {
    const fx = await seeded({ engine })
    const root = await post(fx, OWNER, { body: 'First', format: 'markdown' })
    expect(root.status).toBe(201)
    expect(root.body['data']).toMatchObject({
      id: '1',
      parent_id: null,
      author: { type: 'user', id: '1' },
      body: 'First',
      format: 'markdown',
      own: true,
      deleted: false,
    })
    const reply = await post(fx, MEMBER, { body: 'Reply', parent_id: '1' })
    expect(reply.body['data']).toMatchObject({ id: '2', parent_id: '1' })
    // A reply to a reply joins the same thread: depth 1 by construction.
    const nested = await post(fx, OWNER, { body: 'Nested', parent_id: 2 })
    expect(nested.body['data']).toMatchObject({ id: '3', parent_id: '1' })

    fx.clock.advance(60_000)
    const edited = await fx.json('PATCH', '/api/comments/invoices/1/2', {
      actor: MEMBER,
      body: { body: 'Reply, edited' },
    })
    expect(edited.status).toBe(200)
    expect(edited.body['data']).toMatchObject({
      body: 'Reply, edited',
      edited_at: '2026-12-13T10:01:00.000Z',
    })

    const deleted = await fx.call('DELETE', '/api/comments/invoices/1/1', { actor: OWNER })
    expect(deleted.status).toBe(204)
    // Twice is a no-op.
    expect((await fx.call('DELETE', '/api/comments/invoices/1/1', { actor: OWNER })).status).toBe(
      204,
    )

    const thread = await fx.json('GET', '/api/comments/invoices/1', { actor: MEMBER })
    expect(thread.status).toBe(200)
    const data = thread.body['data'] as Record<string, unknown>[]
    expect(data.map((c) => c['id'])).toEqual(['1', '2', '3'])
    expect(data[0]).toMatchObject({
      deleted: true,
      deleted_by: 'author',
      body: null,
      mentions: [],
    })
    expect(thread.body['permissions']).toEqual({ comment: true, moderate: false })
    // The erased body is gone from the table too.
    const rows = await fx.rows('comments')
    expect(rows[0]?.['body']).toBe('')
  })

  it('pages with a cursor, oldest first', async () => {
    const fx = await seeded({ engine })
    for (let i = 1; i <= 5; i++) await post(fx, OWNER, { body: `c${i}` })
    const first = await fx.json('GET', '/api/comments/invoices/1?limit=2', { actor: OWNER })
    expect((first.body['data'] as { id: string }[]).map((c) => c.id)).toEqual(['1', '2'])
    expect(first.body['next_cursor']).toBe('2')
    const last = await fx.json('GET', '/api/comments/invoices/1?limit=2&cursor=4', {
      actor: OWNER,
    })
    expect((last.body['data'] as { id: string }[]).map((c) => c.id)).toEqual(['5'])
    expect(last.body['next_cursor']).toBeNull()
  })

  it('reactions: one per user per comment, replaced and cleared', async () => {
    const fx = await seeded({ engine })
    await post(fx, OWNER, { body: 'Ship it' })
    const react = (who: ReturnType<typeof actor>, reaction: string) =>
      fx.json('PUT', '/api/comments/invoices/1/1/reaction', { actor: who, body: { reaction } })
    expect((await react(MEMBER, 'heart')).status).toBe(200)
    expect((await react(MEMBER, 'heart')).status).toBe(200)
    const replaced = await react(MEMBER, 'rocket')
    expect(replaced.body['data']).toMatchObject({
      reactions: { rocket: 1 },
      my_reaction: 'rocket',
    })
    await react(OWNER, 'rocket')
    const both = await react(MODERATOR, 'eyes')
    expect(both.body['data']).toMatchObject({ reactions: { rocket: 2, eyes: 1 } })
    expect(await fx.rows('comment_reactions')).toHaveLength(3)
    const cleared = await fx.json('DELETE', '/api/comments/invoices/1/1/reaction', {
      actor: MEMBER,
    })
    expect(cleared.body['data']).toMatchObject({
      reactions: { rocket: 1, eyes: 1 },
      my_reaction: null,
    })
    // Deleting the comment removes its reactions.
    await fx.call('DELETE', '/api/comments/invoices/1/1', { actor: OWNER })
    expect(await fx.rows('comment_reactions')).toHaveLength(0)
  })
})

describe('authorization (attack-style)', () => {
  it('answers the same 404 for hidden, missing, unlisted and malformed subjects', async () => {
    const fx = await seeded()
    await fx.create('invoices', { number: 'INV-2', owner_id: '4' })
    await fx.connection.run(
      unsafeRaw('test', sql`UPDATE invoices SET deleted_at = CURRENT_TIMESTAMP WHERE id = 2`),
    )
    const paths = [
      '/api/comments/invoices/1', // the stranger may not view it
      '/api/comments/invoices/999', // missing
      '/api/comments/invoices/2', // soft-deleted
      '/api/comments/users/1', // not a subject
      '/api/comments/constructor/1', // prototype key
      '/api/comments/__proto__/1',
      '/api/comments/comments/1', // the package's own table
      '/api/comments/invoices/abc', // a key the engine can't compare
      `/api/comments/invoices/${'9'.repeat(200)}`, // too long
    ]
    const bodies = new Set<string>()
    for (const path of paths) {
      const read = await fx.json('GET', path, { actor: STRANGER })
      expect(read.status, path).toBe(404)
      expect(read.body['code']).toBe('comments_not_found')
      bodies.add(JSON.stringify(read.body))
      const write = await fx.json('POST', path, { actor: STRANGER, body: { body: 'x' } })
      expect(write.status, path).toBe(404)
      bodies.add(JSON.stringify(write.body))
    }
    expect(bodies.size).toBe(1)
    expect(await fx.rows('comments')).toHaveLength(0)
  })

  it('needs a signed-in user', async () => {
    const fx = await seeded()
    expect((await fx.json('GET', '/api/comments/invoices/1')).body['code']).toBe(
      'comments_unauthenticated',
    )
    const write = await fx.json('POST', '/api/comments/invoices/1', { body: { body: 'x' } })
    expect(write.status).toBe(401)
  })

  it('lets a reader without comment read but not write (403, no row)', async () => {
    const fx = await seeded()
    await post(fx, OWNER, { body: 'Hi' })
    const read = await fx.json('GET', '/api/comments/invoices/1', { actor: AUDITOR })
    expect(read.status).toBe(200)
    expect(read.body['permissions']).toEqual({ comment: false, moderate: false })
    for (const [method, path, body] of [
      ['POST', '/api/comments/invoices/1', { body: 'x' }],
      ['PUT', '/api/comments/invoices/1/1/reaction', { reaction: 'heart' }],
      ['DELETE', '/api/comments/invoices/1/1/reaction', undefined],
    ] as const) {
      const response = await fx.json(method, path, { actor: AUDITOR, body })
      expect(response.status, `${method} ${path}`).toBe(403)
      expect(response.body['code']).toBe('comments_forbidden')
    }
    expect(await fx.rows('comments')).toHaveLength(1)
  })

  it('denies everything when a subject has no policy, or the policy throws', async () => {
    const throwing = {
      view: () => {
        throw new Error('boom')
      },
    }
    const fx = await seeded({ policies: { Invoice: throwing } })
    const read = await fx.json('GET', '/api/comments/invoices/1', { actor: OWNER })
    expect(read.status).toBe(404)
    const notes = await fx.json('POST', '/api/comments/notes/1', {
      actor: OWNER,
      body: { body: 'x' },
    })
    expect(notes.status).toBe(404)
  })

  it('requires the comment ability explicitly (a view-only policy denies writes)', async () => {
    const fx = await seeded({ policies: { Invoice: { view: () => true } } })
    const write = await post(fx, OWNER, { body: 'x' })
    expect(write.status).toBe(403)
  })
})

describe('ownership and moderation (attack-style)', () => {
  it("refuses to edit or delete another user's comment; moderators delete, never edit", async () => {
    const fx = await seeded()
    await post(fx, OWNER, { body: 'Mine' })
    const edit = await fx.json('PATCH', '/api/comments/invoices/1/1', {
      actor: MEMBER,
      body: { body: 'Hijacked' },
    })
    expect(edit.status).toBe(403)
    const remove = await fx.call('DELETE', '/api/comments/invoices/1/1', { actor: MEMBER })
    expect(remove.status).toBe(403)
    const modEdit = await fx.json('PATCH', '/api/comments/invoices/1/1', {
      actor: MODERATOR,
      body: { body: 'Moderated' },
    })
    expect(modEdit.status).toBe(403)
    // Same id, another actor type: not the author.
    const service = { ...OWNER, type: 'service' }
    const spoof = await fx.json('PATCH', '/api/comments/invoices/1/1', {
      actor: service as typeof OWNER,
      body: { body: 'Spoofed' },
    })
    expect([403, 404]).toContain(spoof.status)
    expect((await fx.rows('comments'))[0]?.['body']).toBe('Mine')
    const thread = await fx.json('GET', '/api/comments/invoices/1', { actor: MODERATOR })
    expect(thread.body['permissions']).toEqual({ comment: true, moderate: true })
    expect(
      (await fx.call('DELETE', '/api/comments/invoices/1/1', { actor: MODERATOR })).status,
    ).toBe(204)
    const after = await fx.json('GET', '/api/comments/invoices/1', { actor: OWNER })
    expect((after.body['data'] as Record<string, unknown>[])[0]).toMatchObject({
      deleted: true,
      deleted_by: 'moderator',
    })
  })

  it('refuses edits and reactions on a deleted comment, and replies to it', async () => {
    const fx = await seeded()
    await post(fx, OWNER, { body: 'Gone soon' })
    await fx.call('DELETE', '/api/comments/invoices/1/1', { actor: OWNER })
    const edit = await fx.json('PATCH', '/api/comments/invoices/1/1', {
      actor: OWNER,
      body: { body: 'Back' },
    })
    expect(edit.body['code']).toBe('comments_deleted')
    const react = await fx.json('PUT', '/api/comments/invoices/1/1/reaction', {
      actor: OWNER,
      body: { reaction: 'heart' },
    })
    expect(react.status).toBe(409)
    const reply = await post(fx, OWNER, { body: 'Reply', parent_id: '1' })
    expect(reply.status).toBe(422)
    expect(JSON.stringify(reply.body)).toContain('invalid_parent')
  })

  it('a comment id of another subject is 404 (no cross-thread edits or replies)', async () => {
    const fx = await seeded()
    await fx.create('invoices', { number: 'INV-2', owner_id: '1' })
    await post(fx, OWNER, { body: 'On 2' }, '/api/comments/invoices/2')
    const edit = await fx.json('PATCH', '/api/comments/invoices/1/1', {
      actor: OWNER,
      body: { body: 'x' },
    })
    expect(edit.status).toBe(404)
    const reply = await post(fx, OWNER, { body: 'x', parent_id: '1' })
    expect(reply.status).toBe(422)
    const malformed = await fx.json('PATCH', '/api/comments/invoices/1/0x1', {
      actor: OWNER,
      body: { body: 'x' },
    })
    expect(malformed.status).toBe(404)
  })
})

describe('mentions (attack-style)', () => {
  it('keeps only users the author may see; missing and hidden users look the same', async () => {
    const fx = await seeded()
    // Users 2, 3, 5 are on the red team, 4 is blue, 999 doesn't exist, abc can't be an id.
    const response = await post(fx, OWNER, {
      body: 'cc <@2> <@4> <@999> <@abc> <@3> <@2>',
    })
    expect(response.status).toBe(201)
    expect((response.body['data'] as { mentions: string[] }).mentions).toEqual(['2', '3'])
    const notified = (await fx.rows('notifications')).map((row) => row['notifiable_id'])
    expect(notified.sort()).toEqual(['2', '3'])
    // A hidden user and a missing user give the same answer shape.
    const hidden = await post(fx, OWNER, { body: 'hi <@4>' })
    const missing = await post(fx, OWNER, { body: 'hi <@998>' })
    const strip = (body: Record<string, unknown>) => {
      const { id: _id, body: _b, ...rest } = body['data'] as Record<string, unknown>
      return rest
    }
    expect(strip(hidden.body)).toEqual(strip(missing.body))
  })

  it('notifies only users mentioned for the first time, never the author, with pointers only', async () => {
    const fx = await seeded()
    await post(fx, OWNER, { body: 'Secret plan for <@2> and me <@1>' })
    let rows = await fx.rows('notifications')
    expect(rows).toHaveLength(1)
    const data = JSON.parse(String(rows[0]?.['data'])) as Record<string, unknown>
    expect(data).toEqual({
      comment_id: '1',
      subject_type: 'invoices',
      subject_id: '1',
      author_type: 'user',
      author_id: '1',
    })
    expect(JSON.stringify(rows)).not.toContain('Secret plan')
    await fx.json('PATCH', '/api/comments/invoices/1/1', {
      actor: OWNER,
      body: { body: 'Plan for <@2> and <@3>' },
    })
    await fx.json('PATCH', '/api/comments/invoices/1/1', {
      actor: OWNER,
      body: { body: 'Plan for <@3>' },
    })
    await fx.json('PATCH', '/api/comments/invoices/1/1', {
      actor: OWNER,
      body: { body: 'Plan for <@2> <@3>' },
    })
    rows = await fx.rows('notifications')
    expect(rows.map((row) => row['notifiable_id']).sort()).toEqual(['2', '3'])
  })

  it('refuses more than mentions.max distinct mentions', async () => {
    const fx = await seeded({ settings: { subjects: { invoices: {} }, mentions: { max: 2 } } })
    const response = await post(fx, OWNER, { body: '<@1> <@2> <@3>' })
    expect(response.status).toBe(422)
    expect(JSON.stringify(response.body)).toContain('too_many_mentions')
  })
})

describe('bodies and limits (attack-style)', () => {
  it('stores HTML and script as inert text and serves HTML-inert JSON', async () => {
    const fx = await seeded()
    const xss = '<script>alert(1)</script><img src=x onerror=alert(1)> [x](javascript:alert(1))'
    const response = await fx.call('POST', '/api/comments/invoices/1', {
      actor: OWNER,
      body: { body: xss, format: 'markdown' },
    })
    expect(response.status).toBe(201)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'")
    const raw = await response.text()
    expect(raw).not.toContain('<')
    expect(raw).not.toContain('>')
    expect((JSON.parse(raw) as { data: { body: string } }).data.body).toBe(xss)
    expect((await fx.rows('comments'))[0]?.['body']).toBe(xss)
  })

  it('refuses control, bidi-override and oversized text with every issue at once', async () => {
    const fx = await seeded({ settings: { subjects: { invoices: {} }, maxLength: 10 } })
    const response = await post(fx, OWNER, {
      body: 'evil‮txt.exe\u0000 and more',
      format: 'html',
    })
    expect(response.status).toBe(422)
    const codes = (response.body['issues'] as { code: string }[]).map((issue) => issue.code)
    expect(codes).toEqual(
      expect.arrayContaining(['too_long', 'bidi_control', 'invalid_characters', 'invalid_format']),
    )
    // Messages never echo the submitted text.
    expect(JSON.stringify(response.body)).not.toContain('evil')
    const empty = await post(fx, OWNER, { body: '   \n ' })
    expect(JSON.stringify(empty.body)).toContain('"required"')
    const wrong = await post(fx, OWNER, { body: 42 })
    expect(JSON.stringify(wrong.body)).toContain('invalid_type')
  })

  it('refuses unknown members, prototype keys and non-objects', async () => {
    const fx = await seeded()
    const polluted = await fx.json('POST', '/api/comments/invoices/1', {
      actor: OWNER,
      raw: '{"body":"x","__proto__":{"admin":true},"constructor":{"prototype":{"x":1}},"author_id":"9"}',
    })
    expect(polluted.status).toBe(422)
    const members = (polluted.body['issues'] as { path: string[] }[]).map((issue) => issue.path[0])
    expect(members).toEqual(expect.arrayContaining(['__proto__', 'constructor', 'author_id']))
    expect(({} as Record<string, unknown>)['admin']).toBeUndefined()
    expect(
      (await fx.json('POST', '/api/comments/invoices/1', { actor: OWNER, raw: '[1]' })).status,
    ).toBe(422)
    expect(
      (await fx.json('POST', '/api/comments/invoices/1', { actor: OWNER, raw: '{' })).status,
    ).toBe(422)
    const form = await fx.json('POST', '/api/comments/invoices/1', {
      actor: OWNER,
      raw: 'body=x',
      headers: { 'content-type': 'text/plain' },
    })
    expect(form.status).toBe(415)
    expect(await fx.rows('comments')).toHaveLength(0)
  })

  it('refuses oversized requests before parsing (413)', async () => {
    const fx = await seeded({ settings: { subjects: { invoices: {} }, maxBodyBytes: 1024 } })
    const big = await post(fx, OWNER, { body: 'x'.repeat(5_000) })
    expect(big.status).toBe(413)
    expect(big.body['code']).toBe('comments_payload_too_large')
  })

  it('refuses unknown reactions, prototype names included', async () => {
    const fx = await seeded()
    await post(fx, OWNER, { body: 'x' })
    for (const reaction of ['__proto__', 'constructor', '👍', 'HEART', '', 1, null]) {
      const response = await fx.json('PUT', '/api/comments/invoices/1/1/reaction', {
        actor: OWNER,
        body: { reaction },
      })
      expect(response.status, String(reaction)).toBe(422)
    }
    const missing = await fx.json('PUT', '/api/comments/invoices/1/1/reaction', {
      actor: OWNER,
      body: {},
    })
    expect(missing.status).toBe(422)
    expect(await fx.rows('comment_reactions')).toHaveLength(0)
  })

  it('refuses malformed page queries (400)', async () => {
    const fx = await seeded()
    for (const query of ['limit=0', 'limit=101', 'cursor=abc', 'cursor=1&cursor=2', 'sort=id']) {
      const response = await fx.json('GET', `/api/comments/invoices/1?${query}`, { actor: OWNER })
      expect(response.status, query).toBe(400)
      expect(response.body['code']).toBe('comments_invalid_query')
    }
  })
})

describe('rate limits (attack-style)', () => {
  it('limits writes per actor across subjects, with Retry-After, before any work', async () => {
    const fx = await seeded({
      settings: { subjects: { invoices: {}, notes: {} }, rateLimits: { writes: 3, reactions: 2 } },
    })
    await fx.create('notes', { text: 'n' })
    expect((await post(fx, OWNER, { body: '1' })).status).toBe(201)
    expect((await post(fx, OWNER, { body: '2' }, '/api/comments/notes/1')).status).toBe(201)
    // An invalid request still counts: floods cost a counter, not queries.
    expect((await post(fx, OWNER, { body: '' })).status).toBe(422)
    const limited = await post(fx, OWNER, { body: '4' }, '/api/comments/notes/1')
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toMatch(/^[1-9][0-9]*$/)
    // Hidden subjects and garbage bodies are limited too (no database work).
    expect((await post(fx, OWNER, { body: 'x' }, '/api/comments/invoices/999')).status).toBe(429)
    // Another actor has its own budget.
    expect((await post(fx, MEMBER, { body: 'mine' })).status).toBe(201)
    // Parallel bursts can't all pass.
    const burst = await Promise.all(
      Array.from({ length: 6 }, () => post(fx, MODERATOR, { body: 'burst' })),
    )
    expect(burst.filter((response) => response.status === 201)).toHaveLength(3)
    // Reactions have their own budget.
    const react = () =>
      fx.json('PUT', '/api/comments/invoices/1/1/reaction', {
        actor: OWNER,
        body: { reaction: 'heart' },
      })
    expect((await react()).status).toBe(200)
    expect((await react()).status).toBe(200)
    expect((await react()).status).toBe(429)
  })

  it('keys the limit on the actor, not the tenant', async () => {
    const fx = await commentsApp({
      tenancy: true,
      settings: { subjects: { invoices: {} }, rateLimits: { writes: 2 } },
    })
    await fx.create('invoices', { number: 'A', owner_id: '1' }, TENANT_A)
    await fx.create('invoices', { number: 'B', owner_id: '1' }, TENANT_B)
    const as = (tenant: string) => actor('1', ['member'], tenant)
    expect((await post(fx, as(TENANT_A), { body: 'a' })).status).toBe(201)
    expect((await post(fx, as(TENANT_B), { body: 'b' }, '/api/comments/invoices/2')).status).toBe(
      201,
    )
    expect((await post(fx, as(TENANT_A), { body: 'c' })).status).toBe(429)
  })
})

describe('csrf', () => {
  it('refuses a cookie-authenticated write without a token', async () => {
    const fx = await seeded()
    const response = await fx.call('POST', '/api/comments/invoices/1', {
      actor: OWNER,
      body: { body: 'forged' },
      csrf: true,
      headers: { cookie: 'strutvane_session=abc' },
    })
    expect(response.status).toBe(419)
    expect(await fx.rows('comments')).toHaveLength(0)
  })
})

describe('tenancy (attack-style)', () => {
  it('never reads, writes, edits or reacts across tenants', async () => {
    const fx = await commentsApp({ tenancy: true })
    await fx.create('invoices', { number: 'A-1', owner_id: '1' }, TENANT_A)
    await fx.create('invoices', { number: 'B-1', owner_id: '1' }, TENANT_B)
    const a = actor('1', ['member'], TENANT_A)
    const b = actor('2', ['member'], TENANT_B)
    expect((await post(fx, a, { body: 'tenant A secret' })).status).toBe(201)
    // Invoice 1 is tenant A's: tenant B sees nothing and can't write to it.
    expect((await fx.json('GET', '/api/comments/invoices/1', { actor: b })).status).toBe(404)
    expect((await post(fx, b, { body: 'x' })).status).toBe(404)
    // Tenant B's own invoice (2) can't reach tenant A's comment 1.
    const reply = await post(fx, b, { body: 'x', parent_id: '1' }, '/api/comments/invoices/2')
    expect(reply.status).toBe(422)
    const edit = await fx.json('PATCH', '/api/comments/invoices/2/1', {
      actor: b,
      body: { body: 'x' },
    })
    expect(edit.status).toBe(404)
    const react = await fx.json('PUT', '/api/comments/invoices/2/1/reaction', {
      actor: b,
      body: { reaction: 'heart' },
    })
    expect(react.status).toBe(404)
    // No tenant at all: nothing.
    expect(
      (await fx.json('GET', '/api/comments/invoices/1', { actor: actor('1', ['member']) })).status,
    ).toBe(404)
    const rows = await fx.rows('comments')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.['tenant_id']).toBe(TENANT_A)
  })

  it('keeps per-tenant threads on a global record', async () => {
    const fx = await commentsApp({ tenancy: true })
    await fx.create('notes', { text: 'shared' })
    const a = actor('1', ['member'], TENANT_A)
    const b = actor('2', ['member'], TENANT_B)
    await post(fx, a, { body: 'from A' }, '/api/comments/notes/1')
    await post(fx, b, { body: 'from B' }, '/api/comments/notes/1')
    const threadB = await fx.json('GET', '/api/comments/notes/1', { actor: b })
    expect(JSON.stringify(threadB.body)).toContain('from B')
    expect(JSON.stringify(threadB.body)).not.toContain('from A')
  })
})

describe('failure', () => {
  it('answers 503 and logs codes only when the tables are missing', async () => {
    const fx = await seeded()
    await fx.connection.run(unsafeRaw('test', sql`DROP TABLE comment_reactions`))
    await fx.connection.run(unsafeRaw('test', sql`DROP TABLE comments`))
    const response = await fx.json('GET', '/api/comments/invoices/1', { actor: OWNER })
    expect(response.status).toBe(503)
    expect(response.body['code']).toBe('comments_unavailable')
    const warning = fx.logger.entries.find(
      (entry) => entry.message === 'comments: a request failed',
    )
    expect(warning?.fields).toBeDefined()
    expect(JSON.stringify(warning?.fields)).not.toMatch(/no such table/i)
  })
})
