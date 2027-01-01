/**
 * Row-level security on PostgreSQL (PGlite), as a non-owner runtime role (ADR-0007 rule 4): the
 * installer's tenant migration enables the RESTRICTIVE policy on both tables, so even SQL that
 * forgets the tenant (or names the other one) sees and writes nothing outside the transaction's
 * tenant, and the API works under it.
 */
import { runWithoutTenant, sql, unsafeRaw } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import { actor, commentsApp, TENANT_A, TENANT_B } from './helpers/app.ts'

async function rlsApp() {
  const fx = await commentsApp({ engine: 'pglite', tenancy: true, runtimeRole: true })
  await fx.create('invoices', { number: 'A-1', owner_id: '1' }, TENANT_A)
  await fx.create('invoices', { number: 'B-1', owner_id: '2' }, TENANT_B)
  await fx.create('users', { name: 'Ada', team: 'red' })
  await fx.create('users', { name: 'Bo', team: 'red' })
  return fx
}

describe('row-level security (PGlite, runtime role)', () => {
  it('posts, reacts, mentions and reads per tenant under RLS', async () => {
    const fx = await rlsApp()
    const who = await fx.connection.run(sql`SELECT current_user AS u`)
    expect(who.rows[0]?.['u']).toBe('app_runtime')
    const a = actor('1', ['member'], TENANT_A)
    const b = actor('2', ['member'], TENANT_B)
    expect(
      (await fx.json('POST', '/api/comments/invoices/1', { actor: a, body: { body: 'A <@2>' } }))
        .status,
    ).toBe(201)
    expect(
      (await fx.json('POST', '/api/comments/invoices/2', { actor: b, body: { body: 'B' } })).status,
    ).toBe(201)
    const react = await fx.json('PUT', '/api/comments/invoices/1/1/reaction', {
      actor: a,
      body: { reaction: 'heart' },
    })
    expect(react.body['data']).toMatchObject({ reactions: { heart: 1 }, my_reaction: 'heart' })
    const threadA = await fx.json('GET', '/api/comments/invoices/1', { actor: a })
    expect(threadA.body['data']).toMatchObject([{ body: 'A <@2>', mentions: ['2'] }])
    expect((threadA.body['data'] as unknown[]).length).toBe(1)
    // Tenant B can't see A's invoice, nor A's comment through its own.
    expect((await fx.json('GET', '/api/comments/invoices/1', { actor: b })).status).toBe(404)
    expect(
      (await fx.json('PATCH', '/api/comments/invoices/2/1', { actor: b, body: { body: 'x' } }))
        .status,
    ).toBe(404)
    // Deleting clears reactions under RLS too.
    expect((await fx.call('DELETE', '/api/comments/invoices/1/1', { actor: a })).status).toBe(204)
  })

  it('hides every row from SQL that names no tenant, and refuses writes into another tenant', async () => {
    const fx = await rlsApp()
    await fx.json('POST', '/api/comments/invoices/1', {
      actor: actor('1', ['member'], TENANT_A),
      body: { body: 'secret' },
    })
    for (const table of ['comments', 'comment_reactions']) {
      // RLS would show the runtime role no rows without a tenant, so framework 0.8 refuses the
      // statement instead of answering 0 (framework#188).
      await expect(
        fx.app.run(() =>
          runWithoutTenant('attack test', () =>
            fx.connection.run(
              unsafeRaw('attack test', sql`SELECT COUNT(*) AS n FROM ${sql.id(table)}`),
            ),
          ),
        ),
      ).rejects.toMatchObject({ code: 'tenant_bypass_blocked_by_rls' })
    }
    const asB = await fx.app.run(() =>
      runWithoutTenant('attack test', () =>
        fx.connection.run(
          unsafeRaw(
            'attack test',
            sql`SELECT COUNT(*) AS n FROM comments WHERE tenant_id = ${TENANT_A}`,
          ),
          { tenantId: TENANT_B },
        ),
      ),
    )
    expect(Number(asB.rows[0]?.['n'])).toBe(0)
    await expect(
      fx.app.run(() =>
        runWithoutTenant('attack test', () =>
          fx.connection.run(
            unsafeRaw(
              'attack test',
              sql`INSERT INTO comments (tenant_id, subject_type, subject_id, author_type, author_id, body, format, mentions, notified, posted_at) VALUES (${TENANT_A}, 'invoices', '1', 'user', '9', 'forged', 'text', '[]', '[]', 0)`,
            ),
            { tenantId: TENANT_B },
          ),
        ),
      ),
    ).rejects.toThrow()
  })

  it('counts and clears reactions under RLS when tenancy is only in config/tenancy.ts (regression)', async () => {
    const fx = await commentsApp({
      engine: 'pglite',
      tenancy: true,
      tenancyFile: true,
      runtimeRole: true,
    })
    await fx.create('invoices', { number: 'A-1', owner_id: '1' }, TENANT_A)
    const a = actor('1', ['member'], TENANT_A)
    await fx.json('POST', '/api/comments/invoices/1', { actor: a, body: { body: 'x' } })
    const react = await fx.json('PUT', '/api/comments/invoices/1/1/reaction', {
      actor: a,
      body: { reaction: 'heart' },
    })
    expect(react.body['data']).toMatchObject({ reactions: { heart: 1 }, my_reaction: 'heart' })
    const count = async (): Promise<number> => {
      const result = await fx.app.run(() =>
        runWithoutTenant('test', () =>
          fx.connection.run(unsafeRaw('test', sql`SELECT COUNT(*) AS n FROM comment_reactions`), {
            tenantId: TENANT_A,
          }),
        ),
      )
      return Number(result.rows[0]?.['n'])
    }
    expect(await count()).toBe(1)
    expect((await fx.call('DELETE', '/api/comments/invoices/1/1', { actor: a })).status).toBe(204)
    expect(await count()).toBe(0)
  })
})
