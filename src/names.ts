/**
 * The name rules every identifier the comments package stores or accepts must follow: subject
 * tables, keys (subject, comment, user ids), model names and reaction names.
 *
 * **Why so strict?** These names reach SQL (as bound values), JSON keys a reader iterates, and the
 * framework's policy discovery (a model name becomes a file name). A name like `__proto__` could
 * pollute a reader's prototype, a key with quotes or slashes has no business being an id, and a
 * model name that isn't plain PascalCase must never reach policy discovery. Anything else is
 * refused, never escaped.
 *
 * @module
 */

/** A table name, as `config/comments.ts` lists it (`invoices`, `order_lines`). */
export const TABLE_NAME: RegExp = /^[a-z][a-z0-9_]{0,62}$/

/** A model class name: PascalCase, the shape the framework's policy discovery accepts. */
export const MODEL_NAME: RegExp = /^[A-Z][A-Za-z0-9]{0,99}$/

/** A subject, user or actor key as text: ids, UUIDs, slugs. */
export const KEY_TEXT: RegExp = /^[A-Za-z0-9_.:@-]{1,128}$/

/** A comment id as it appears in a URL or a body: a positive integer. */
export const COMMENT_ID: RegExp = /^[1-9][0-9]{0,15}$/

/** An actor type (`user`, `service`). */
export const ACTOR_TYPE: RegExp = /^[a-z][a-z0-9_]{0,31}$/

/** Names refused wherever a client's text could become an object key. */
export const REFUSED_NAMES: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

/**
 * The closed set of reactions (GitHub's eight). Names, not emoji code points: nothing for Unicode
 * tricks to hide in, and the UI owns the glyphs.
 */
export const REACTIONS = [
  'thumbs_up',
  'thumbs_down',
  'laugh',
  'hooray',
  'confused',
  'heart',
  'rocket',
  'eyes',
] as const

/**
 * One reaction name.
 *
 * @example
 * const reaction: Reaction = 'heart'
 */
export type Reaction = (typeof REACTIONS)[number]

/**
 * Is `value` one of the {@link REACTIONS}?
 *
 * @example
 * isReaction('heart') // true
 * isReaction('__proto__') // false
 */
export function isReaction(value: unknown): value is Reaction {
  return typeof value === 'string' && (REACTIONS as readonly string[]).includes(value)
}

/**
 * The model class name for a table, the way the framework names models: singular, PascalCase
 * (`invoices` → `Invoice`, `order_lines` → `OrderLine`, `categories` → `Category`).
 *
 * Only the last word is singularized, with the common English rules; an app whose model is named
 * differently sets `subjects.<table>.model` in `config/comments.ts`.
 *
 * @example
 * modelNameFor('order_lines') // 'OrderLine'
 */
export function modelNameFor(table: string): string {
  const words = table.split('_').filter((word) => word !== '')
  const last = words.pop() ?? table
  return [...words, singular(last)]
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join('')
}

function singular(word: string): string {
  if (/ies$/.test(word) && word.length > 3) return `${word.slice(0, -3)}y`
  if (/(ss|us|is)$/.test(word)) return word
  if (/(ches|shes|xes|zes|sses)$/.test(word)) return word.slice(0, -2)
  if (/s$/.test(word) && word.length > 1) return word.slice(0, -1)
  return word
}

/**
 * A key (`42`, a UUID, a slug) as the text the package stores, or `undefined` when it isn't one.
 *
 * @example
 * keyText(42) // '42'
 * keyText({}) // undefined
 */
export function keyText(key: unknown): string | undefined {
  if (typeof key === 'number' && Number.isSafeInteger(key)) return String(key)
  if (typeof key === 'bigint') return key.toString()
  if (typeof key === 'string' && KEY_TEXT.test(key)) return key
  return undefined
}

/**
 * The value to look a key up with: integer keys as numbers (so every engine compares them as
 * integers), anything else as text.
 *
 * @example
 * keyValue('42') // 42
 * keyValue('01937e2a-…') // '01937e2a-…'
 */
export function keyValue(id: string): string | number {
  return /^[1-9][0-9]{0,14}$/.test(id) ? Number(id) : id
}
