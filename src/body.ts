/**
 * Comment bodies: the checks on write and the mention tokens (RFC §6, §9).
 *
 * A body is stored as the text the author typed, never as HTML, so there is no sanitizer to get
 * wrong. What this module refuses is text that is dangerous **as text**: control characters,
 * lone surrogates and noncharacters (which break storage and logs), and bidirectional override
 * and isolate characters ("Trojan Source": text that shows one thing and says another).
 *
 * @module
 */
import { KEY_TEXT } from './names.ts'

/**
 * One problem with a body: an issue code from the catalog and its parameters.
 *
 * @example
 * const issue: BodyIssue = { code: 'too_long', params: { max: 5000 } }
 */
export interface BodyIssue {
  readonly code: 'required' | 'too_long' | 'too_many_lines' | 'invalid_characters' | 'bidi_control'
  readonly params?: Readonly<Record<string, number>>
}

/**
 * The result of {@link checkBody}: the normalized text, or every issue found.
 *
 * @example
 * const result: BodyCheck = { ok: true, text: 'Thanks!' }
 */
export type BodyCheck =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly issues: readonly BodyIssue[] }

/**
 * The limits a body is checked against.
 *
 * @example
 * const limits: BodyLimits = { maxLength: 5000, maxLines: 500 }
 */
export interface BodyLimits {
  /** Most characters (Unicode code points). */
  readonly maxLength: number
  /** Most lines. */
  readonly maxLines: number
}

/**
 * Normalize and check a body: line endings to `\n`, Unicode NFC, trimmed; then not empty, within
 * the limits, and free of control, bidirectional-control, surrogate and noncharacter code points.
 *
 * @example
 * checkBody('  Hello\r\nworld ', { maxLength: 5000, maxLines: 500 }) // { ok: true, text: 'Hello\nworld' }
 * checkBody('a‮b', { maxLength: 5000, maxLines: 500 }).ok // false (bidi_control)
 */
export function checkBody(raw: string, limits: BodyLimits): BodyCheck {
  // Lone surrogates first: normalize() and the code-point walk below assume well-formed text.
  if (!raw.isWellFormed()) return { ok: false, issues: [{ code: 'invalid_characters' }] }
  const text = raw.replace(/\r\n?/g, '\n').normalize('NFC').trim()
  if (text === '') return { ok: false, issues: [{ code: 'required' }] }
  const issues: BodyIssue[] = []
  let length = 0
  let lines = 1
  let invalid = false
  let bidi = false
  for (const char of text) {
    length++
    const cp = char.codePointAt(0) ?? 0
    if (cp === 0x0a) lines++
    else if (isBidiControl(cp)) bidi = true
    else if (isForbidden(cp)) invalid = true
  }
  if (length > limits.maxLength)
    issues.push({ code: 'too_long', params: { max: limits.maxLength } })
  if (lines > limits.maxLines)
    issues.push({ code: 'too_many_lines', params: { max: limits.maxLines } })
  if (invalid) issues.push({ code: 'invalid_characters' })
  if (bidi) issues.push({ code: 'bidi_control' })
  return issues.length === 0 ? { ok: true, text } : { ok: false, issues }
}

/** U+202A–U+202E (embeddings and overrides), U+2066–U+2069 (isolates). */
function isBidiControl(cp: number): boolean {
  return (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)
}

/**
 * C0 controls other than tab and newline, DEL, C1 controls, tag characters (U+E0000–U+E007F:
 * invisible text a reader never sees but a parser or a model does) and noncharacters.
 */
function isForbidden(cp: number): boolean {
  if (cp < 0x20) return cp !== 0x09
  if (cp >= 0x7f && cp <= 0x9f) return true
  if (cp >= 0xe0000 && cp <= 0xe007f) return true
  if (cp >= 0xfdd0 && cp <= 0xfdef) return true
  return (cp & 0xfffe) === 0xfffe
}

/** A mention token: `<@id>` (Slack's shape). No nested quantifiers: linear time on any input. */
const MENTION = /<@([A-Za-z0-9_.:@-]{1,128})>/g

/**
 * The distinct ids mentioned in a body (`<@id>` tokens), in order of first appearance. Collection
 * stops after `limit + 1` ids, so a caller can tell "too many" without walking a huge body twice.
 *
 * @example
 * mentionedIds('Thanks <@7> and <@12>, cc <@7>') // ['7', '12']
 */
export function mentionedIds(text: string, limit: number = Number.POSITIVE_INFINITY): string[] {
  const ids = new Set<string>()
  for (const match of text.matchAll(MENTION)) {
    const id = match[1]
    if (id !== undefined && KEY_TEXT.test(id)) ids.add(id)
    if (ids.size > limit) break
  }
  return [...ids]
}
