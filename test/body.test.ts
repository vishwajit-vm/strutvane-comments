/**
 * Body checks and mention tokens, with fuzzing: the checker never throws, never accepts a
 * forbidden code point, and is idempotent on what it accepts.
 */
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { checkBody, mentionedIds } from '../src/body.ts'

const LIMITS = { maxLength: 50, maxLines: 3 }

describe('checkBody', () => {
  it('normalizes line endings, Unicode and outer whitespace', () => {
    expect(checkBody('  Hello\r\nworld\r! ', LIMITS)).toEqual({ ok: true, text: 'Hello\nworld\n!' })
    // e + combining acute → é (NFC).
    expect(checkBody('Café', LIMITS)).toEqual({ ok: true, text: 'Café' })
    expect(checkBody('tab\there', LIMITS)).toEqual({ ok: true, text: 'tab\there' })
  })

  it('keeps HTML as text (never stripped, never rewritten)', () => {
    expect(checkBody('<b>bold</b> & <script>', LIMITS)).toEqual({
      ok: true,
      text: '<b>bold</b> & <script>',
    })
  })

  it('refuses empty bodies', () => {
    expect(checkBody(' \n\t ', LIMITS)).toEqual({ ok: false, issues: [{ code: 'required' }] })
  })

  it('counts code points and lines', () => {
    expect(checkBody('😀'.repeat(50), LIMITS).ok).toBe(true)
    expect(checkBody('😀'.repeat(51), LIMITS)).toEqual({
      ok: false,
      issues: [{ code: 'too_long', params: { max: 50 } }],
    })
    expect(checkBody('a\nb\nc\nd', LIMITS)).toEqual({
      ok: false,
      issues: [{ code: 'too_many_lines', params: { max: 3 } }],
    })
  })

  it.each([
    ['NUL', '\u0000'],
    ['bell', '\u0007'],
    ['escape', '\u001b'],
    ['DEL', '\u007f'],
    ['C1', '\u0085'],
    ['noncharacter FFFE', '￾'],
    ['noncharacter FDD0', '﷐'],
    ['plane-1 noncharacter', '\u{1fffe}'],
    ['tag character', '\u{e0041}'],
  ])('refuses %s', (_name, char) => {
    expect(checkBody(`a${char}b`, LIMITS)).toEqual({
      ok: false,
      issues: [{ code: 'invalid_characters' }],
    })
  })

  it('refuses lone surrogates', () => {
    expect(checkBody('a\ud800b', LIMITS)).toEqual({
      ok: false,
      issues: [{ code: 'invalid_characters' }],
    })
  })

  it.each(['‪', '‫', '‬', '‭', '‮', '⁦', '⁧', '⁨', '⁩'])(
    'refuses the bidirectional control U+%s (Trojan Source)',
    (char) => {
      expect(checkBody(`if (admin${char}) {`, LIMITS)).toEqual({
        ok: false,
        issues: [{ code: 'bidi_control' }],
      })
    },
  )

  it('keeps right-to-left text and marks (they reorder nothing on their own)', () => {
    expect(checkBody('שלום ‏ world', LIMITS).ok).toBe(true)
  })

  it('reports every issue at once', () => {
    const result = checkBody(`${'x'.repeat(60)}\u0000‮\n\n\n\n`, { maxLength: 10, maxLines: 1 })
    expect(result.ok).toBe(false)
    if (!result.ok)
      expect(result.issues.map((issue) => issue.code)).toEqual([
        'too_long',
        'invalid_characters',
        'bidi_control',
      ])
  })

  it('fuzz: never throws, never accepts a forbidden code point, is idempotent', async () => {
    await fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 200 }), (raw) => {
        const result = checkBody(raw, { maxLength: 1_000, maxLines: 1_000 })
        if (!result.ok) return
        for (const char of result.text) {
          const cp = char.codePointAt(0) ?? 0
          expect(cp < 0x20 && cp !== 0x09 && cp !== 0x0a).toBe(false)
          expect(cp >= 0x7f && cp <= 0x9f).toBe(false)
          expect((cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)).toBe(false)
        }
        expect(result.text.isWellFormed()).toBe(true)
        expect(checkBody(result.text, { maxLength: 1_000, maxLines: 1_000 })).toEqual(result)
      }),
      { numRuns: 500 },
    )
  })
})

describe('mentionedIds', () => {
  it('finds distinct <@id> tokens in order', () => {
    expect(mentionedIds('Thanks <@7> and <@u_12>, cc <@7> <@a.b:c@d-e>')).toEqual([
      '7',
      'u_12',
      'a.b:c@d-e',
    ])
  })

  it('ignores anything that is not a token', () => {
    expect(mentionedIds('@7 <7> <@> <@ 7> <@7 > <@a/b> <@<@8>>')).toEqual(['8'])
    expect(mentionedIds(`<@${'x'.repeat(129)}>`)).toEqual([])
  })

  it('stops after limit + 1 ids', () => {
    const body = Array.from({ length: 1_000 }, (_, i) => `<@${i + 1}>`).join(' ')
    expect(mentionedIds(body, 10)).toHaveLength(11)
  })

  it('fuzz: never throws and only returns valid ids', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 300 }), (text) => {
        for (const id of mentionedIds(text)) expect(id).toMatch(/^[A-Za-z0-9_.:@-]{1,128}$/)
      }),
      { numRuns: 300 },
    )
  })
})
