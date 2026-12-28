/**
 * The store on a real database: the reaction insert race becomes an update, the notified list is
 * bounded, and hand-written statements fail closed without a tenant.
 */
import { UniqueViolationError } from '@strutvane/framework/database'
import { describe, expect, it } from 'vitest'
import type { ModelRow, RowModel, RowQuery } from '../src/orm.ts'
import { jsonValue, numberValue, textValue } from '../src/orm.ts'
import { CommentStore, MAX_NOTIFIED } from '../src/store.ts'
import { commentsApp } from './helpers/app.ts'

const subject = { type: 'invoices', id: '1' }
const author = { type: 'user', id: '7' }

describe('CommentStore', () => {
  it('turns a lost reaction insert race into an update', async () => {
    const fx = await commentsApp()
    const store = new CommentStore()
    await fx.app.run(async () => {
      const created = await store.create({
        subject,
        parentId: undefined,
        author,
        body: 'x',
        format: 'text',
        mentions: [],
        postedAt: 1,
      })
      // A reactions model whose first lookup misses, as if another request inserted in between.
      const real = (await import('../src/orm.ts')).rowModel('comment_reactions')
      let lookups = 0
      const racing: RowModel = {
        table: real.table,
        connection: () => real.connection(),
        info: () => real.info(),
        transaction: (work) => real.transaction(work),
        forceCreate: (input) => real.forceCreate(input),
        query: () => {
          lookups++
          const query = real.query()
          if (lookups !== 1) return query
          return missing(query)
        },
      }
      await new CommentStore({ reactions: real }).react(created.id, author, 'heart', 2)
      await new CommentStore({ reactions: racing }).react(created.id, author, 'rocket', 3)
      const summary = await store.reactions([created.id], author)
      expect(summary.counts.get(created.id)).toEqual({ rocket: 1 })
      expect(summary.mine.get(created.id)).toBe('rocket')
      expect(await store.reactions([], author)).toEqual({ counts: new Map(), mine: new Map() })
    })
  })

  it('rethrows other insert errors, and a unique violation without a winner', async () => {
    const fx = await commentsApp()
    await fx.app.run(async () => {
      const failing = (error: unknown): RowModel =>
        ({
          query: () => emptyQuery(),
          forceCreate: async () => {
            throw error
          },
        }) as unknown as RowModel
      const unique = new UniqueViolationError('comment_reactions', ['comment_id'], {
        cause: undefined,
      })
      await expect(
        new CommentStore({ reactions: failing(unique) }).react('1', author, 'heart', 1),
      ).rejects.toBe(unique)
      const other = new Error('boom')
      await expect(
        new CommentStore({ reactions: failing(other) }).react('1', author, 'heart', 1),
      ).rejects.toBe(other)
    })
  })

  it('bounds the notified list', async () => {
    const fx = await commentsApp()
    const store = new CommentStore()
    await fx.app.run(async () => {
      const created = await store.create({
        subject,
        parentId: undefined,
        author,
        body: 'x',
        format: 'text',
        mentions: [],
        postedAt: 1,
      })
      const found = await store.find(subject, created.id)
      if (found === undefined) throw new Error('missing')
      await store.markNotified(
        found.row,
        Array.from({ length: 80 }, (_, i) => String(i)),
      )
      await store.markNotified(found.row, ['1'])
      const again = await store.find(subject, created.id)
      expect(again?.comment.notified).toHaveLength(MAX_NOTIFIED)
    })
  })

  it('refuses hand-written statements without a tenant when tenancy is on', async () => {
    const fx = await commentsApp({ tenancy: true })
    const store = new CommentStore({ tenant: () => undefined })
    await fx.app.run(async () => {
      await expect(store.reactions(['1'], author)).rejects.toMatchObject({
        name: 'TenantRequiredError',
      })
    })
  })

  it('reads column values the way every engine returns them', () => {
    expect(jsonValue('["a"]')).toEqual(['a'])
    expect(jsonValue('{')).toBeUndefined()
    expect(jsonValue(['a'])).toEqual(['a'])
    expect(textValue(null)).toBeUndefined()
    expect(textValue(12)).toBe('12')
    expect(numberValue(10n)).toBe(10)
    expect(numberValue('x')).toBeUndefined()
    expect(numberValue(undefined)).toBeUndefined()
  })
})

/** A query whose `first()` finds nothing (the other members are the real ones). */
function missing(query: RowQuery): RowQuery {
  const wrap = (inner: RowQuery): RowQuery =>
    new Proxy(inner, {
      get(target, key) {
        if (key === 'first') return async (): Promise<ModelRow | undefined> => undefined
        const member = Reflect.get(target, key) as unknown
        if (typeof member !== 'function') return member
        return (...args: unknown[]) => {
          const result = (member as (...a: unknown[]) => unknown).apply(target, args)
          return result === target ? wrap(target) : result
        }
      },
    })
  return wrap(query)
}

/** A query that matches nothing, for a model stub. */
function emptyQuery(): RowQuery {
  const query: RowQuery = {
    where: () => query,
    whereIn: () => query,
    orderBy: () => query,
    limit: () => query,
    get: async () => [],
    first: async () => undefined,
    find: async () => undefined,
  }
  return query
}
