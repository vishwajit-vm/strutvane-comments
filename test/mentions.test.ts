/**
 * Mention resolution and delivery: the default resolver asks the user policy and never widens;
 * a custom resolver bound by the app wins; delivery failures never fail the comment.
 */
import type { NotificationManager } from '@strutvane/framework'
import { MailNotification, NotificationManagerToken } from '@strutvane/framework'
import { EventBusToken } from '@strutvane/framework/core'
import { describe, expect, it } from 'vitest'
import { MentionResolverToken } from '../src/mentions.ts'
import { createMentionDispatcher, MENTIONED_EVENT, mentionNotification } from '../src/notify.ts'
import type { StoredComment } from '../src/store.ts'
import { actor, commentsApp, MemoryLogger } from './helpers/app.ts'

async function app(options: Parameters<typeof commentsApp>[0] = {}) {
  const fx = await commentsApp(options)
  await fx.create('invoices', { number: 'INV-1', owner_id: '1' })
  for (const [name, team] of [
    ['Ada', 'red'],
    ['Bo', 'red'],
    ['Cy', 'blue'],
  ])
    await fx.create('users', { name, team })
  return fx
}

const comment: StoredComment = {
  id: '1',
  parentId: undefined,
  subject: { type: 'invoices', id: '42' },
  author: { type: 'user', id: '7' },
  body: 'x',
  format: 'text',
  mentions: [],
  notified: [],
  postedAt: 0,
  editedAt: undefined,
  removedAt: undefined,
  removedBy: undefined,
}

describe('mention resolution', () => {
  it('emits comments.mentioned with the tenant-free payload and the author', async () => {
    const fx = await app()
    const events: unknown[] = []
    fx.app.make(EventBusToken).on(MENTIONED_EVENT as never, (event) => {
      events.push(event)
    })
    await fx.json('POST', '/api/comments/invoices/1', {
      actor: actor('1'),
      body: { body: 'hi <@2>' },
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: MENTIONED_EVENT,
      payload: {
        commentId: '1',
        subjectType: 'invoices',
        subjectId: '1',
        author: { type: 'user', id: '1' },
        userIds: ['2'],
      },
      actor: { id: '1', type: 'user' },
    })
  })

  it('uses a resolver the app bound, but only ever narrows to ids in the body', async () => {
    const seen: string[][] = []
    const fx = await app({
      before: (application) =>
        application.container.value(MentionResolverToken, {
          resolve: async (ids) => {
            seen.push([...ids])
            return ['3', '99', 'not-in-body']
          },
        }),
    })
    const response = await fx.json('POST', '/api/comments/invoices/1', {
      actor: actor('1'),
      body: { body: '<@2> <@3> <@99>' },
    })
    expect(seen).toEqual([['2', '3', '99']])
    expect((response.body['data'] as { mentions: string[] }).mentions).toEqual(['3', '99'])
  })

  it('treats a throwing resolver as no mentions, and saves the comment', async () => {
    const fx = await app({
      before: (application) =>
        application.container.value(MentionResolverToken, {
          resolve: async () => {
            throw new Error('directory down: secret detail')
          },
        }),
    })
    const response = await fx.json('POST', '/api/comments/invoices/1', {
      actor: actor('1'),
      body: { body: '<@2>' },
    })
    expect(response.status).toBe(201)
    expect((response.body['data'] as { mentions: string[] }).mentions).toEqual([])
    expect(fx.logger.messages('warn')).toContain('comments: the mention resolver failed')
    expect(JSON.stringify(fx.logger.entries)).not.toContain('secret detail')
  })

  it('denies every mention when the user model has no policy', async () => {
    const fx = await app({
      policies: {
        Invoice: { view: () => true, comment: () => true } as never,
      },
    })
    const response = await fx.json('POST', '/api/comments/invoices/1', {
      actor: actor('1'),
      body: { body: '<@1> <@2>' },
    })
    expect((response.body['data'] as { mentions: string[] }).mentions).toEqual([])
  })

  it('does nothing with mentions when they are disabled', async () => {
    const fx = await app({ settings: { subjects: { invoices: {} }, mentions: { enabled: false } } })
    const response = await fx.json('POST', '/api/comments/invoices/1', {
      actor: actor('1'),
      body: { body: '<@2>' },
    })
    expect((response.body['data'] as { mentions: string[] }).mentions).toEqual([])
    expect(await fx.rows('notifications')).toHaveLength(0)
  })

  it('sends no notification when they are off, but still emits the event', async () => {
    const fx = await app({
      settings: { subjects: { invoices: {} }, notifications: { mentions: false } },
    })
    let events = 0
    fx.app.make(EventBusToken).on(MENTIONED_EVENT as never, () => {
      events++
    })
    await fx.json('POST', '/api/comments/invoices/1', {
      actor: actor('1'),
      body: { body: '<@2>' },
    })
    expect(events).toBe(1)
    expect(await fx.rows('notifications')).toHaveLength(0)
  })

  it('never fails the comment when delivery fails (a channel without a message)', async () => {
    const fx = await app({
      settings: { subjects: { invoices: {} }, notifications: { via: ['slack'] } },
    })
    const response = await fx.json('POST', '/api/comments/invoices/1', {
      actor: actor('1'),
      body: { body: '<@2>' },
    })
    expect(response.status).toBe(201)
    expect(fx.logger.messages('warn')).toContain('comments: a mention notification failed')
  })

  it('uses a bound notification manager', async () => {
    const sent: unknown[] = []
    const manager = {
      send: async (notifiables: unknown, notification: unknown) => {
        sent.push({ notifiables, notification })
        return { deferred: false, reports: [] }
      },
    } as unknown as NotificationManager
    const fx = await app({
      before: (application) => application.container.value(NotificationManagerToken, manager),
    })
    await fx.json('POST', '/api/comments/invoices/1', {
      actor: actor('1'),
      body: { body: '<@2>' },
    })
    expect(sent).toHaveLength(1)
  })
})

describe('notification cap (regression)', () => {
  it('stops notifying new people on edits once MAX_NOTIFIED were told about a comment', async () => {
    const fx = await commentsApp({
      settings: { subjects: { invoices: {} }, mentions: { max: 50 } },
    })
    await fx.create('invoices', { number: 'INV-1', owner_id: '1' })
    for (let i = 1; i <= 52; i++) await fx.create('users', { name: `u${i}`, team: 'red' })
    const ids = Array.from({ length: 50 }, (_, i) => `<@${i + 2}>`).join(' ')
    await fx.json('POST', '/api/comments/invoices/1', { actor: actor('1'), body: { body: ids } })
    expect(await fx.rows('notifications')).toHaveLength(50)
    const edited = await fx.json('PATCH', '/api/comments/invoices/1/1', {
      actor: actor('1'),
      body: { body: '<@52> only now' },
    })
    expect((edited.body['data'] as { mentions: string[] }).mentions).toEqual(['52'])
    expect(await fx.rows('notifications')).toHaveLength(50)
  })
})

describe('createMentionDispatcher', () => {
  const quietBus = {
    emit: async () => undefined,
    listenerCount: () => 0,
  }

  it('skips the author and does nothing without recipients', async () => {
    const calls: unknown[] = []
    const dispatcher = createMentionDispatcher({
      settings: { mentions: true, via: ['database'] },
      bus: () => quietBus,
      notifications: () =>
        ({
          send: async (...args: unknown[]) => {
            calls.push(args)
            return { deferred: false, reports: [] }
          },
        }) as unknown as NotificationManager,
      userType: () => 'users',
      logger: new MemoryLogger(),
    })
    await dispatcher.dispatch(comment, ['7'], undefined)
    expect(calls).toHaveLength(0)
    await dispatcher.dispatch({ ...comment, author: { type: 'service', id: '7' } }, ['7'], 'x')
    expect(calls).toHaveLength(1)
  })

  it('skips notifications when the app has no manager, and logs failing listeners by name', async () => {
    const logger = new MemoryLogger()
    const dispatcher = createMentionDispatcher({
      settings: { mentions: true, via: ['database'] },
      bus: () => ({
        emit: async () => {
          throw Object.assign(new TypeError('listener said: secret'), { code: 42 })
        },
        listenerCount: () => 1,
      }),
      notifications: () => undefined,
      userType: () => 'users',
      logger,
    })
    await dispatcher.dispatch(comment, ['9'], undefined)
    expect(logger.entries).toEqual([
      {
        level: 'warn',
        message: 'comments: a mention event listener failed',
        fields: { error: 'TypeError', code: null },
      },
    ])
  })

  it('builds pointer-only messages for the database, broadcast and mail channels', async () => {
    const Notification = mentionNotification(['database', 'broadcast', 'mail'])
    const data = {
      comment_id: '1',
      subject_type: 'invoices',
      subject_id: '42',
      author_type: 'user',
      author_id: '7',
    }
    const notification = Notification.with(data) as unknown as {
      messageFor(channel: string, notifiable: unknown, ctx: unknown): unknown
      via(notifiable: unknown): unknown
    }
    expect(notification.via({})).toEqual(['database', 'broadcast', 'mail'])
    expect(await notification.messageFor('database', {}, {})).toEqual(data)
    expect(await notification.messageFor('broadcast', {}, {})).toEqual({ data })
    expect(await notification.messageFor('mail', {}, {})).toBeInstanceOf(MailNotification)
  })
})
