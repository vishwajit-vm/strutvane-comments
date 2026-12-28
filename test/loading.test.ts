/**
 * How subjects and mentioned users are loaded (RFC §3, `src/subjects.ts`): through the app's own
 * model classes, so their global scopes apply to every policy decision; plain rows only when a
 * table opts in; never by guessing. And one record has one thread, whatever the URL's spelling of
 * its key.
 */
import { Model } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import { actorOf } from '../src/service.ts'
import type { FindableModel } from '../src/subjects.ts'
import { actor, commentsApp } from './helpers/app.ts'

/** An app model whose global scope hides drafts (the usual Laravel pattern). */
function publishedInvoices(): FindableModel {
  const Base = (Model as unknown as (table: string) => new () => object)('invoices')
  class Invoice extends Base {
    static globalScopes = {
      published: (query: { where(column: string, value: unknown): unknown }) =>
        query.where('number', 'like-published'),
    }
  }
  return Invoice as unknown as FindableModel
}

const openPolicy = {
  view: (user: unknown) => user !== null,
  comment: (user: unknown) => user !== null,
}

describe('subject loading (regression: policies see the app’s own model)', () => {
  it("honours the app model's global scope: a hidden record is the same 404, and takes no comment", async () => {
    const fx = await commentsApp({
      classes: { invoices: publishedInvoices() },
      policies: { Invoice: openPolicy as never, User: openPolicy as never },
    })
    await fx.create('invoices', { number: 'draft', owner_id: '1' })
    await fx.create('invoices', { number: 'like-published', owner_id: '1' })
    const hidden = await fx.json('GET', '/api/comments/invoices/1', { actor: actor('1') })
    expect(hidden.status).toBe(404)
    const write = await fx.json('POST', '/api/comments/invoices/1', {
      actor: actor('1'),
      body: { body: 'on a draft' },
    })
    expect(write.status).toBe(404)
    const visible = await fx.json('GET', '/api/comments/invoices/2', { actor: actor('1') })
    expect(visible.status).toBe(200)
    expect(await fx.rows('comments')).toHaveLength(0)
  })

  it('refuses to boot when a subject has no resolver entry and no plainRows', async () => {
    await expect(
      commentsApp({ resolver: 'none', settings: { subjects: { invoices: {} } } }),
    ).rejects.toThrow(/subjects\.invoices can't be loaded the app's way.*SubjectResolverToken/)
  })

  it('loads plain rows only for a table that opted in', async () => {
    const fx = await commentsApp({
      resolver: 'none',
      settings: { subjects: { invoices: { plainRows: true } }, mentions: { plainRows: true } },
    })
    await fx.create('invoices', { number: 'INV-1', owner_id: '1' })
    await fx.create('users', { name: 'Ada', team: 'red' })
    await fx.create('users', { name: 'Bo', team: 'red' })
    const posted = await fx.json('POST', '/api/comments/invoices/1', {
      actor: actor('1'),
      body: { body: 'hi <@2>' },
    })
    expect(posted.status).toBe(201)
    expect((posted.body['data'] as { mentions: string[] }).mentions).toEqual(['2'])
  })

  it('resolves no mention (and says so at boot) when users can’t be loaded the app’s way', async () => {
    const fx = await commentsApp({
      resolver: 'none',
      settings: { subjects: { invoices: { plainRows: true } } },
    })
    expect(fx.logger.messages('warn')).toContain(
      'comments: mentions resolve nobody until users can be loaded',
    )
    await fx.create('invoices', { number: 'INV-1', owner_id: '1' })
    await fx.create('users', { name: 'Ada', team: 'red' })
    await fx.create('users', { name: 'Bo', team: 'red' })
    const posted = await fx.json('POST', '/api/comments/invoices/1', {
      actor: actor('1'),
      body: { body: 'hi <@2>' },
    })
    expect((posted.body['data'] as { mentions: string[] }).mentions).toEqual([])
  })

  it("honours the users model's scope for mentions", async () => {
    const Base = (Model as unknown as (table: string) => new () => object)('users')
    class User extends Base {
      static globalScopes = {
        active: (query: { where(column: string, value: unknown): unknown }) =>
          query.where('team', 'red'),
      }
    }
    const fx = await commentsApp({
      classes: { users: User as unknown as FindableModel },
      policies: {
        Invoice: openPolicy as never,
        User: { view: (who: unknown) => who !== null } as never,
      },
    })
    await fx.create('invoices', { number: 'INV-1', owner_id: '1' })
    await fx.create('users', { name: 'Ada', team: 'red' })
    await fx.create('users', { name: 'Gone', team: 'archived' })
    const posted = await fx.json('POST', '/api/comments/invoices/1', {
      actor: actor('1'),
      body: { body: '<@1> <@2>' },
    })
    expect((posted.body['data'] as { mentions: string[] }).mentions).toEqual(['1'])
  })
})

describe('one record, one thread (regression: canonical keys)', () => {
  it.each(['01', '001', '1'])(
    'files a comment on /invoices/%s under the record’s own key',
    async (spelling) => {
      const fx = await commentsApp()
      await fx.create('invoices', { number: 'INV-1', owner_id: '1' })
      const posted = await fx.json('POST', `/api/comments/invoices/${spelling}`, {
        actor: actor('1'),
        body: { body: 'x' },
      })
      expect(posted.status).toBe(201)
      expect((await fx.rows('comments'))[0]?.['subject_id']).toBe('1')
      const thread = await fx.json('GET', '/api/comments/invoices/1', { actor: actor('1') })
      expect(thread.body['data']).toHaveLength(1)
    },
  )
})

describe('actorOf (regression: unknown actor types are not users)', () => {
  it('maps users, refuses types it can’t store, never folds them into user', () => {
    expect(actorOf({ id: '7', type: 'user', roles: [], attrs: {} } as never)).toEqual({
      type: 'user',
      id: '7',
    })
    expect(actorOf({ id: 7 } as never)).toEqual({ type: 'user', id: '7' })
    expect(actorOf({ id: '7', type: 'service', roles: [], attrs: {} } as never)).toEqual({
      type: 'service',
      id: '7',
    })
    expect(actorOf({ id: '7', type: 'Service' } as never)).toBeUndefined()
    expect(actorOf({ id: '7', type: 'api-token' } as never)).toBeUndefined()
    expect(actorOf({ id: '7', type: 5 } as never)).toBeUndefined()
    expect(actorOf({ id: 'a b' } as never)).toBeUndefined()
    expect(actorOf(null)).toBeUndefined()
  })
})
