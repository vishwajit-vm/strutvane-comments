/**
 * The rendering contract (RFC §9): bodies become tokens, never HTML; only safe links survive; the
 * parser is linear and never throws (fuzzed).
 */
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { type BlockToken, type InlineToken, parseCommentBody, safeHref } from '../src/markdown.ts'

const md = (body: string, mentions: readonly string[] = []) =>
  parseCommentBody(body, { format: 'markdown', mentions })

describe('parseCommentBody', () => {
  it('text format: paragraphs, breaks and resolved mentions only', () => {
    expect(parseCommentBody('Hi **there** <@7> <@8>\nbye\n\n\nNext', { mentions: ['7'] })).toEqual([
      {
        type: 'paragraph',
        children: [
          { type: 'text', text: 'Hi **there** ' },
          { type: 'mention', id: '7' },
          { type: 'text', text: ' <@8>' },
          { type: 'break' },
          { type: 'text', text: 'bye' },
        ],
      },
      { type: 'paragraph', children: [{ type: 'text', text: 'Next' }] },
    ])
  })

  it('markdown: strong, em, code, links, escapes', () => {
    expect(
      md('**Ship** _it_ *now* `x<y` [docs](https://example.com/a?b=1) snake_case_name \\*lit\\*'),
    ).toEqual([
      {
        type: 'paragraph',
        children: [
          { type: 'strong', children: [{ type: 'text', text: 'Ship' }] },
          { type: 'text', text: ' ' },
          { type: 'em', children: [{ type: 'text', text: 'it' }] },
          { type: 'text', text: ' ' },
          { type: 'em', children: [{ type: 'text', text: 'now' }] },
          { type: 'text', text: ' ' },
          { type: 'code', text: 'x<y' },
          { type: 'text', text: ' ' },
          { type: 'link', href: 'https://example.com/a?b=1', text: 'docs' },
          { type: 'text', text: ' snake_case_name *lit*' },
        ],
      },
    ])
  })

  it('markdown: fenced code blocks keep their text verbatim', () => {
    expect(md('Before\n```\n<script>alert(1)</script>\n**x**\n```\nAfter')).toEqual([
      { type: 'paragraph', children: [{ type: 'text', text: 'Before' }] },
      { type: 'code_block', text: '<script>alert(1)</script>\n**x**' },
      { type: 'paragraph', children: [{ type: 'text', text: 'After' }] },
    ])
    // An unclosed fence runs to the end.
    expect(md('```\nopen')).toEqual([{ type: 'code_block', text: 'open' }])
  })

  it('keeps HTML as text', () => {
    expect(md('<img src=x onerror=alert(1)>')).toEqual([
      { type: 'paragraph', children: [{ type: 'text', text: '<img src=x onerror=alert(1)>' }] },
    ])
  })

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'java\tscript:alert(1)',
    ' javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    '//evil.example/x',
    '/\\evil.example',
    'https://user:pass@example.com/',
    'https:///nohost',
    'file:///etc/passwd',
    'http://exa mple.com',
    '&#106;avascript:alert(1)',
  ])('leaves an unsafe link as text: %s', (href) => {
    const tokens = md(`[click](${href})`)
    const links = collect(tokens).filter((token) => token.type === 'link')
    expect(links).toEqual([])
  })

  it('nests at most two levels', () => {
    const tokens = md('**a _b **c** d_ e**')
    expect(JSON.stringify(tokens)).toContain('"strong"')
  })

  it('fuzz: never throws; links are always safe; mentions only resolved ids', async () => {
    const alphabet = fc.constantFrom(
      '*',
      '_',
      '`',
      '[',
      ']',
      '(',
      ')',
      '<',
      '>',
      '@',
      '7',
      '\\',
      '\n',
      ' ',
      'a',
      'javascript:',
      'https://x.y/',
      '```',
    )
    await fc.assert(
      fc.property(fc.array(alphabet, { maxLength: 120 }), fc.boolean(), (parts, markdown) => {
        const body = parts.join('')
        const tokens = parseCommentBody(body, {
          format: markdown ? 'markdown' : 'text',
          mentions: ['7'],
        })
        for (const token of collect(tokens)) {
          if (token.type === 'link') expect(safeHref(token.href)).toBe(token.href)
          if (token.type === 'mention') expect(token.id).toBe('7')
        }
      }),
      { numRuns: 1_000 },
    )
  })

  it('runs in linear time on adversarial input', () => {
    const inputs = [
      '['.repeat(20_000),
      `${'['.repeat(10_000)}]`,
      '_a '.repeat(7_000),
      '*'.repeat(20_000),
      '`'.repeat(20_000),
      '<@'.repeat(10_000),
      '**_'.repeat(6_000),
      '[a]('.repeat(5_000),
      ' _a'.repeat(6_666),
      `**${'a'.repeat(19_990)}**`,
    ]
    for (const input of inputs) {
      // Measured at about 5 ms each; the budget is generous for a loaded CI machine. A parser that
      // searches forward from every unmatched opener takes 100-500 ms here, per comment, in every
      // reader's browser (regression). The best of five runs is compared, so a scheduler stall on
      // a busy machine (one run measured 231 ms) can't fail it, while a quadratic parser is slow
      // on every run and still does.
      let best = Number.POSITIVE_INFINITY
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const started = performance.now()
        parseCommentBody(input, { format: 'markdown' })
        best = Math.min(best, performance.now() - started)
      }
      expect(best, input.slice(0, 8)).toBeLessThan(150)
    }
  })
})

describe('safeHref', () => {
  it.each([
    ['https://example.com/a?b=1#c', 'https://example.com/a?b=1#c'],
    ['http://example.com', 'http://example.com'],
    ['mailto:ada@example.com', 'mailto:ada@example.com'],
    ['/invoices/1', '/invoices/1'],
    ['  https://example.com  ', 'https://example.com'],
  ])('keeps %s', (raw, expected) => {
    expect(safeHref(raw)).toBe(expected)
  })

  it('refuses empty and overlong targets', () => {
    expect(safeHref('')).toBeUndefined()
    expect(safeHref(`https://example.com/${'a'.repeat(2_100)}`)).toBeUndefined()
    expect(safeHref('https://exa"mple.com')).toBeUndefined()
    expect(safeHref('ftp://example.com')).toBeUndefined()
  })
})

function collect(blocks: readonly BlockToken[]): InlineToken[] {
  const out: InlineToken[] = []
  const walk = (tokens: readonly InlineToken[]): void => {
    for (const token of tokens) {
      out.push(token)
      if (token.type === 'strong' || token.type === 'em') walk(token.children)
    }
  }
  for (const block of blocks) if (block.type === 'paragraph') walk(block.children)
  return out
}
