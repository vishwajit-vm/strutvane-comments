/**
 * `config/comments.ts` validation: defaults, every setting checked, unknown keys refused, and the
 * names that must never become subjects.
 */
import { describe, expect, it } from 'vitest'
import { CommentsProblem } from '../src/errors.ts'
import { resolveSettings } from '../src/settings.ts'

const fails = (raw: unknown, pattern: RegExp): void => {
  let caught: unknown
  try {
    resolveSettings(raw)
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(CommentsProblem)
  expect((caught as CommentsProblem).code).toBe('comments_invalid_config')
  expect((caught as Error).message).toMatch(pattern)
}

describe('resolveSettings', () => {
  it('fills the defaults', () => {
    const settings = resolveSettings(undefined)
    expect(settings).toMatchObject({
      enabled: true,
      path: '/api/comments',
      maxLength: 5_000,
      maxLines: 500,
      maxBodyBytes: 32_768,
      formats: ['text', 'markdown'],
      mentions: { enabled: true, table: 'users', model: 'User', ability: 'view', max: 10 },
      notifications: { mentions: true, via: ['database'] },
      rateLimits: { writes: 30, reactions: 60 },
      moderationPolicy: 'Comment',
    })
    expect(Object.keys(settings.subjects)).toEqual([])
    expect(resolveSettings(null).enabled).toBe(true)
  })

  it('names models the framework way, and keeps explicit ones', () => {
    const settings = resolveSettings({
      subjects: {
        invoices: {},
        order_lines: true,
        categories: {},
        tickets: { model: 'SupportTicket' },
        status: {},
        boxes: {},
      },
    })
    expect(settings.subjects['invoices']?.model).toBe('Invoice')
    expect(settings.subjects['order_lines']?.model).toBe('OrderLine')
    expect(settings.subjects['categories']?.model).toBe('Category')
    expect(settings.subjects['tickets']?.model).toBe('SupportTicket')
    expect(settings.subjects['status']?.model).toBe('Status')
    expect(settings.subjects['boxes']?.model).toBe('Box')
  })

  it('keeps subjects on a null-prototype object (a URL segment is looked up there)', () => {
    const settings = resolveSettings({ subjects: { invoices: {} } })
    expect(Object.hasOwn(settings.subjects, 'constructor')).toBe(false)
    expect((settings.subjects as Record<string, unknown>)['constructor']).toBeUndefined()
  })

  it('refuses unknown keys everywhere', () => {
    fails({ subjcts: {} }, /unknown setting "subjcts"/)
    fails({ subjects: { invoices: { modle: 'X' } } }, /subjects.invoices has an unknown setting/)
    fails({ mentions: { maximum: 3 } }, /mentions has an unknown setting/)
    fails({ notifications: { channels: [] } }, /notifications has an unknown setting/)
    fails({ rateLimits: { reads: 3 } }, /rateLimits has an unknown setting/)
    fails({ 'a"b': 1 }, /unknown setting "a\?b"/)
  })

  it('refuses the package tables and bad table names as subjects', () => {
    fails({ subjects: { comments: {} } }, /may not list comments/)
    fails({ subjects: { comment_reactions: {} } }, /may not list comment_reactions/)
    fails({ subjects: { Invoices: {} } }, /not a table name/)
    fails({ subjects: { 'a;drop': {} } }, /not a table name/)
    fails({ subjects: [] }, /subjects must be an object/)
    fails({ subjects: { invoices: 'yes' } }, /subjects.invoices must be an object/)
    fails({ subjects: { invoices: { model: '../x' } } }, /PascalCase/)
  })

  it('checks every value', () => {
    fails({ enabled: 'yes' }, /enabled must be true or false/)
    fails({ path: 'api/comments' }, /path must be/)
    fails({ path: '/api/../x' }, /path must be/)
    fails({ path: '/api/comments/' }, /path must be/)
    fails({ maxLength: 0 }, /maxLength/)
    fails({ maxLength: 20_001 }, /maxLength/)
    fails({ maxLength: 1.5 }, /maxLength/)
    fails({ maxLines: 0 }, /maxLines/)
    fails({ maxBodyBytes: 100 }, /maxBodyBytes/)
    fails({ formats: [] }, /formats/)
    fails({ formats: ['html'] }, /formats may only hold/)
    fails({ mentions: { table: 'Users' } }, /mentions.table/)
    fails({ mentions: { ability: 'view; drop' } }, /mentions.ability/)
    fails({ mentions: { model: 'user' } }, /mentions.model/)
    fails({ mentions: { max: 51 } }, /mentions.max/)
    fails({ notifications: { via: [] } }, /notifications.via/)
    fails({ notifications: { via: ['Mail'] } }, /notifications.via/)
    fails({ notifications: { mentions: 1 } }, /notifications.mentions/)
    fails({ rateLimits: { writes: 0 } }, /rateLimits.writes/)
    fails({ moderationPolicy: 'comment' }, /moderationPolicy/)
    fails({ messages: { 'other.key': 'x' } }, /messages must map/)
    fails({ messages: { 'comments.issue.required': 'x'.repeat(501) } }, /messages must map/)
    fails('x', /the file must be an object/)
  })

  it('accepts a full configuration', () => {
    const settings = resolveSettings({
      enabled: false,
      path: '/api/v2/discussion',
      subjects: { tickets: {} },
      maxLength: 100,
      maxLines: 10,
      maxBodyBytes: 2048,
      formats: ['text', 'text'],
      mentions: { enabled: false, table: 'members', model: 'Member', ability: 'mention', max: 0 },
      notifications: { mentions: false, via: ['database', 'mail', 'database'] },
      rateLimits: { writes: 5, reactions: 6 },
      moderationPolicy: 'Moderation',
      messages: { 'comments.issue.required': 'Write something.' },
    })
    expect(settings).toMatchObject({
      enabled: false,
      path: '/api/v2/discussion',
      formats: ['text'],
      notifications: { mentions: false, via: ['database', 'mail'] },
      messages: { 'comments.issue.required': 'Write something.' },
    })
  })
})
