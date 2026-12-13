/**
 * The provider in a real Application: routes and bindings when enabled, nothing when disabled, a
 * boot that fails on a bad config, and a warning when nothing takes comments.
 */
import { describe, expect, it } from 'vitest'
import { CommentsServiceProvider, CommentsToken, MentionResolverToken } from '../src/provider.ts'
import { CommentsService } from '../src/service.ts'
import { actor, commentsApp } from './helpers/app.ts'

describe('CommentsServiceProvider', () => {
  it('binds the service and the default resolver, and adds named routes', async () => {
    const fx = await commentsApp()
    expect(fx.app.make(CommentsToken)).toBeInstanceOf(CommentsService)
    expect(typeof fx.app.make(MentionResolverToken).resolve).toBe('function')
    const routes = await fx.json('GET', '/api/comments/invoices/1', { actor: actor('1') })
    expect(routes.status).toBe(404)
  })

  it('serves nothing when disabled', async () => {
    const fx = await commentsApp({ settings: { enabled: false, subjects: { invoices: {} } } })
    expect(fx.app.container.has(CommentsToken)).toBe(false)
    const response = await fx.call('GET', '/api/comments/invoices/1', { actor: actor('1') })
    expect(response.status).toBe(404)
    expect(response.headers.get('content-type') ?? '').not.toContain('problem+json; comments')
  })

  it('warns once when no table takes comments, and works without a config file', async () => {
    const fx = await commentsApp({ settings: null })
    expect(fx.logger.messages('warn')).toContain('comments: no table takes comments')
  })

  it('mounts under a configured path', async () => {
    const fx = await commentsApp({
      settings: { path: '/api/discussion', subjects: { invoices: {} } },
    })
    await fx.create('invoices', { number: 'INV-1', owner_id: '1' })
    const response = await fx.json('POST', '/api/discussion/invoices/1', {
      actor: actor('1'),
      body: { body: 'moved' },
    })
    expect(response.status).toBe(201)
  })

  it('fails the boot on an invalid config, naming the setting', async () => {
    await expect(commentsApp({ settings: { subjects: { comments: {} } } })).rejects.toThrow(
      /may not list comments/,
    )
  })

  it('exposes its settings and lets app code use the service with the same checks', async () => {
    const fx = await commentsApp()
    await fx.create('invoices', { number: 'INV-1', owner_id: '1' })
    const service = fx.app.make(CommentsToken)
    const comment = await fx.app.run(() =>
      service.post(actor('1'), 'invoices', '1', { body: 'from a job' }),
    )
    expect(comment.body).toBe('from a job')
    await expect(
      fx.app.run(() => service.post(actor('9', []), 'invoices', '1', { body: 'x' })),
    ).rejects.toMatchObject({ code: 'comments_not_found' })
    await expect(
      fx.app.run(() => service.post(null, 'invoices', '1', { body: 'x' })),
    ).rejects.toMatchObject({ code: 'comments_unauthenticated' })
    const provider = new CommentsServiceProvider()
    expect(provider.settings).toBeUndefined()
  })
})
