/**
 * `config/comments.ts`: which records take comments, and the limits.
 *
 * The file is plain data (read from `.env` through `defineConfig`), so it can be cached with
 * `node strut config:cache`. Every key is checked here once, at boot: an unknown key or a value of
 * the wrong shape is an error that names the setting, because a typo in a security setting
 * (`subjcts`, `rateLimit`) would otherwise quietly fall back to something the app didn't mean.
 *
 * @module
 */
import { configError } from './errors.ts'
import type { MessageCatalog } from './messages.ts'
import { MODEL_NAME, modelNameFor, TABLE_NAME } from './names.ts'

/** The key `config/comments.ts` is read under. */
export const CONFIG_KEY = 'comments'

/** Where the API is mounted by default. */
export const DEFAULT_PATH = '/api/comments'

/** The body formats a comment may declare. */
export const FORMATS = ['text', 'markdown'] as const

/**
 * A body format: it only tells the UI how to render the text (§9 of the RFC).
 *
 * @example
 * const format: CommentFormat = 'markdown'
 */
export type CommentFormat = (typeof FORMATS)[number]

/** The package's own tables: never subjects. */
export const OWN_TABLES: readonly string[] = Object.freeze(['comments', 'comment_reactions'])

/**
 * One table that takes comments.
 *
 * @example
 * const invoices: SubjectSettings = { model: 'Invoice' }
 */
export interface SubjectSettings {
  /** The model class name whose policy decides (default: the singular PascalCase of the table). */
  readonly model: string
  /**
   * Load records as plain rows of the table when the app bound no `SubjectResolverToken` for it
   * (default `false`): only for models without global scopes or accessors their policy relies on.
   */
  readonly plainRows: boolean
}

/**
 * How mentions are resolved (RFC §6).
 *
 * @example
 * const mentions: MentionSettings = { enabled: true, table: 'users', model: 'User', ability: 'view', max: 10 }
 */
export interface MentionSettings {
  /** Resolve `<@id>` tokens at all (default `true`). */
  readonly enabled: boolean
  /** The users table (default `users`). */
  readonly table: string
  /** The user model whose policy decides who may be mentioned (default `User`). */
  readonly model: string
  /** The ability asked, with the author as the user and the mentioned user as the record (default `view`). */
  readonly ability: string
  /** Most distinct mentions in one comment (default 10; more is a 422). */
  readonly max: number
  /** Load users as plain rows when no `SubjectResolverToken` knows the users table (default `false`). */
  readonly plainRows: boolean
}

/**
 * Mention notifications (RFC §6).
 *
 * @example
 * const notifications: NotificationSettings = { mentions: true, via: ['database'] }
 */
export interface NotificationSettings {
  /** Send the `comment-mentioned` notification (default `true`). */
  readonly mentions: boolean
  /** Its channels (default `['database']`, the in-app bell). */
  readonly via: readonly string[]
}

/**
 * Requests per actor per minute (RFC §8).
 *
 * @example
 * const limits: RateLimitSettings = { writes: 30, reactions: 60 }
 */
export interface RateLimitSettings {
  /** Creates, edits and deletes (default 30). */
  readonly writes: number
  /** Reaction changes (default 60). */
  readonly reactions: number
}

/**
 * The resolved settings.
 *
 * @example
 * const settings = resolveSettings({ subjects: { invoices: {} } })
 */
export interface CommentsSettings {
  /** Serve the API at all (default `true`: installing the package switches it on). */
  readonly enabled: boolean
  /** Where the API is mounted (default `/api/comments`). */
  readonly path: string
  /** The tables that take comments, keyed by table name (a null-prototype object). */
  readonly subjects: Readonly<Record<string, SubjectSettings>>
  /** Longest body in characters (code points; default 5,000, at most 20,000). */
  readonly maxLength: number
  /** Most lines in a body (default 500). */
  readonly maxLines: number
  /** Largest request body in bytes (default 32 KiB). */
  readonly maxBodyBytes: number
  /** The formats a comment may declare (default both). */
  readonly formats: readonly CommentFormat[]
  readonly mentions: MentionSettings
  readonly notifications: NotificationSettings
  readonly rateLimits: RateLimitSettings
  /** The policy target whose `moderate` decides moderation (default `Comment`). */
  readonly moderationPolicy: string
  /** Message overrides (a partial catalog over the English one). */
  readonly messages: MessageCatalog
}

const DEFAULTS = {
  enabled: true,
  path: DEFAULT_PATH,
  maxLength: 5_000,
  maxLines: 500,
  maxBodyBytes: 32_768,
  moderationPolicy: 'Comment',
} as const

const TOP_KEYS: ReadonlySet<string> = new Set([
  'enabled',
  'path',
  'subjects',
  'maxLength',
  'maxLines',
  'maxBodyBytes',
  'formats',
  'mentions',
  'notifications',
  'rateLimits',
  'moderationPolicy',
  'messages',
])
const SUBJECT_KEYS: ReadonlySet<string> = new Set(['model', 'plainRows'])
const MENTION_KEYS: ReadonlySet<string> = new Set([
  'enabled',
  'table',
  'model',
  'ability',
  'max',
  'plainRows',
])
const NOTIFICATION_KEYS: ReadonlySet<string> = new Set(['mentions', 'via'])
const LIMIT_KEYS: ReadonlySet<string> = new Set(['writes', 'reactions'])
const PATH = /^(?:\/[a-z0-9][a-z0-9._-]*)+$/
const ABILITY = /^[a-z][A-Za-z0-9]{0,63}$/
const CHANNEL = /^[a-z][a-z0-9_-]{0,31}$/
const MESSAGE_KEY = /^comments\.[a-z_.]{1,100}$/

/**
 * Check `config/comments.ts` and fill in the defaults. `undefined` (no config file) gives the
 * defaults with no subject.
 *
 * @throws CommentsProblem `comments_invalid_config`, naming the setting, on anything wrong.
 * @example
 * resolveSettings({ subjects: { invoices: {} } }).subjects['invoices']?.model // 'Invoice'
 */
export function resolveSettings(raw: unknown): CommentsSettings {
  const input = raw === undefined || raw === null ? {} : record(raw, 'the file')
  for (const key of Object.keys(input))
    if (!TOP_KEYS.has(key)) fail(`unknown setting "${safe(key)}"`)
  return Object.freeze({
    enabled: bool(input['enabled'], 'enabled', DEFAULTS.enabled),
    path: path(input['path']),
    subjects: subjects(input['subjects']),
    maxLength: integer(input['maxLength'], 'maxLength', DEFAULTS.maxLength, 1, 20_000),
    maxLines: integer(input['maxLines'], 'maxLines', DEFAULTS.maxLines, 1, 5_000),
    maxBodyBytes: integer(
      input['maxBodyBytes'],
      'maxBodyBytes',
      DEFAULTS.maxBodyBytes,
      1_024,
      262_144,
    ),
    formats: formats(input['formats']),
    mentions: mentions(input['mentions']),
    notifications: notifications(input['notifications']),
    rateLimits: rateLimits(input['rateLimits']),
    moderationPolicy: modelName(
      input['moderationPolicy'],
      'moderationPolicy',
      DEFAULTS.moderationPolicy,
    ),
    messages: messages(input['messages']),
  })
}

function subjects(value: unknown): Readonly<Record<string, SubjectSettings>> {
  // Null prototype: a table name from a URL is looked up here, and `constructor` must not be found.
  const out = Object.create(null) as Record<string, SubjectSettings>
  if (value === undefined) return Object.freeze(out)
  const input = record(value, 'subjects')
  for (const [table, options] of Object.entries(input)) {
    if (!TABLE_NAME.test(table))
      fail(`subjects has "${safe(table)}", which is not a table name (lowercase, digits, _)`)
    if (OWN_TABLES.includes(table))
      fail(`subjects may not list ${table}: comments on comments are replies`)
    const where = `subjects.${table}`
    const settings = options === true ? {} : record(options, where)
    for (const key of Object.keys(settings))
      if (!SUBJECT_KEYS.has(key)) fail(`${where} has an unknown setting "${safe(key)}"`)
    out[table] = Object.freeze({
      model: modelName(settings['model'], `${where}.model`, modelNameFor(table)),
      plainRows: bool(settings['plainRows'], `${where}.plainRows`, false),
    })
  }
  return Object.freeze(out)
}

function mentions(value: unknown): MentionSettings {
  const input = value === undefined ? {} : record(value, 'mentions')
  for (const key of Object.keys(input))
    if (!MENTION_KEYS.has(key)) fail(`mentions has an unknown setting "${safe(key)}"`)
  const table = input['table'] ?? 'users'
  if (typeof table !== 'string' || !TABLE_NAME.test(table))
    fail('mentions.table must be a table name, such as users')
  const ability = input['ability'] ?? 'view'
  if (typeof ability !== 'string' || !ABILITY.test(ability))
    fail('mentions.ability must be a policy method name, such as view or mention')
  return Object.freeze({
    enabled: bool(input['enabled'], 'mentions.enabled', true),
    table,
    model: modelName(input['model'], 'mentions.model', 'User'),
    ability,
    max: integer(input['max'], 'mentions.max', 10, 0, 50),
    plainRows: bool(input['plainRows'], 'mentions.plainRows', false),
  })
}

function notifications(value: unknown): NotificationSettings {
  const input = value === undefined ? {} : record(value, 'notifications')
  for (const key of Object.keys(input))
    if (!NOTIFICATION_KEYS.has(key)) fail(`notifications has an unknown setting "${safe(key)}"`)
  const via = input['via'] ?? ['database']
  if (
    !Array.isArray(via) ||
    via.length === 0 ||
    via.length > 8 ||
    !via.every((channel) => typeof channel === 'string' && CHANNEL.test(channel))
  )
    fail('notifications.via must be a non-empty list of channel names, such as ["database"]')
  return Object.freeze({
    mentions: bool(input['mentions'], 'notifications.mentions', true),
    via: Object.freeze([...new Set(via as string[])]),
  })
}

function rateLimits(value: unknown): RateLimitSettings {
  const input = value === undefined ? {} : record(value, 'rateLimits')
  for (const key of Object.keys(input))
    if (!LIMIT_KEYS.has(key)) fail(`rateLimits has an unknown setting "${safe(key)}"`)
  return Object.freeze({
    writes: integer(input['writes'], 'rateLimits.writes', 30, 1, 10_000),
    reactions: integer(input['reactions'], 'rateLimits.reactions', 60, 1, 10_000),
  })
}

function formats(value: unknown): readonly CommentFormat[] {
  if (value === undefined) return FORMATS
  if (!Array.isArray(value) || value.length === 0)
    fail(`formats must be a non-empty list of ${FORMATS.join(', ')}`)
  const out: CommentFormat[] = []
  for (const item of value) {
    const format = FORMATS.find((candidate) => candidate === item)
    if (format === undefined) fail(`formats may only hold ${FORMATS.join(', ')}`)
    if (!out.includes(format)) out.push(format)
  }
  return Object.freeze(out)
}

function messages(value: unknown): MessageCatalog {
  const out = Object.create(null) as Record<string, string>
  if (value === undefined) return Object.freeze(out)
  for (const [key, text] of Object.entries(record(value, 'messages'))) {
    if (!MESSAGE_KEY.test(key) || typeof text !== 'string' || text.length > 500)
      fail('messages must map comments.* keys to texts of at most 500 characters')
    out[key] = text
  }
  return Object.freeze(out)
}

function modelName(value: unknown, where: string, fallback: string): string {
  const name = value ?? fallback
  if (typeof name !== 'string' || !MODEL_NAME.test(name))
    fail(`${where} must be a model class name in PascalCase, for example "Invoice"`)
  return name
}

function path(value: unknown): string {
  if (value === undefined) return DEFAULTS.path
  if (typeof value !== 'string' || !PATH.test(value) || value.includes('..'))
    fail('path must be an absolute URL path such as /api/comments (lowercase, no trailing slash)')
  return value
}

function bool(value: unknown, where: string, fallback: boolean): boolean {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') fail(`${where} must be true or false`)
  return value
}

function integer(
  value: unknown,
  where: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    fail(`${where} must be a whole number from ${min} to ${max}`)
  return value
}

function record(value: unknown, where: string): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    fail(`${where} must be an object`)
  return value as Readonly<Record<string, unknown>>
}

/** A key from the config, safe to repeat in a message (the app's own text, but bounded). */
function safe(key: string): string {
  return key.replace(/[^\w.-]/g, '?').slice(0, 64)
}

function fail(detail: string): never {
  throw configError(detail)
}
