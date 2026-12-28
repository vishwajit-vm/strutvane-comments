/**
 * The rendering contract for comment bodies (RFC §9): a body becomes a **token tree**, never
 * HTML. A UI walks the tree and creates its own elements and text nodes (React's default), so no
 * byte of a comment is ever interpreted as markup, whatever it contains.
 *
 * The Markdown subset is deliberately tiny: paragraphs, line breaks, `**strong**`, `_em_` /
 * `*em*`, `` `code` ``, fenced code blocks, links `[label](url)` and `<@id>` mentions. Links keep
 * only `https:`, `http:`, `mailto:` and app paths (`/invoices/1`); anything else (`javascript:`,
 * `data:`, `//host`, credentials, control characters) stays plain text. A mention token becomes a
 * mention only when its id is in the comment's resolved `mentions` (an unresolved `<@99>` is just
 * text). Format `text` keeps only paragraphs, line breaks and mentions.
 *
 * **Bounded work:** one pass over the text; closing markers are found in constant time from
 * tables built once per text (no forward search per opener, no backtracking regular expression
 * over the body), spans are at most {@link SPAN_WINDOW} characters and nesting stops at depth 2,
 * so the work is linear in the body with a small constant, and the parser never throws. Both
 * properties are tested (fuzzing and time budgets).
 *
 * This module has no dependency at all, so a UI can use it as is.
 *
 * @module
 */

/**
 * An inline token.
 *
 * @example
 * const token: InlineToken = { type: 'strong', children: [{ type: 'text', text: 'done' }] }
 */
export type InlineToken =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'strong'; readonly children: readonly InlineToken[] }
  | { readonly type: 'em'; readonly children: readonly InlineToken[] }
  | { readonly type: 'code'; readonly text: string }
  | { readonly type: 'link'; readonly href: string; readonly text: string }
  | { readonly type: 'mention'; readonly id: string }
  | { readonly type: 'break' }

/**
 * A block token.
 *
 * @example
 * const block: BlockToken = { type: 'paragraph', children: [{ type: 'text', text: 'Hi' }] }
 */
export type BlockToken =
  | { readonly type: 'paragraph'; readonly children: readonly InlineToken[] }
  | { readonly type: 'code_block'; readonly text: string }

/**
 * Options for {@link parseCommentBody}.
 *
 * @example
 * const options: ParseOptions = { format: 'markdown', mentions: ['7'] }
 */
export interface ParseOptions {
  /** `text` (default): paragraphs, line breaks and mentions only. */
  readonly format?: 'text' | 'markdown'
  /** The comment's resolved mention ids; other `<@id>` tokens stay text. */
  readonly mentions?: readonly string[]
}

/** How far a closing marker is searched for, in characters. */
export const SPAN_WINDOW = 1_000

/** Longest link target kept as a link. */
export const MAX_HREF = 2_048

const MAX_DEPTH = 2
const MENTION_ID = /^[A-Za-z0-9_.:@-]{1,128}$/

/**
 * Parse a comment body into tokens (see the module docs).
 *
 * @example
 * parseCommentBody('Ship it **now**, <@7>', { format: 'markdown', mentions: ['7'] })
 * // [{ type: 'paragraph', children: [{ type: 'text', text: 'Ship it ' }, { type: 'strong', … }, …] }]
 */
export function parseCommentBody(body: string, options: ParseOptions = {}): BlockToken[] {
  const markdown = options.format === 'markdown'
  const context: Context = { markdown, mentions: new Set(options.mentions ?? []) }
  const blocks: BlockToken[] = []
  const lines = body.replace(/\r\n?/g, '\n').split('\n')
  let paragraph: string[] = []
  const flush = (): void => {
    if (paragraph.length > 0)
      blocks.push({ type: 'paragraph', children: inline(paragraph.join('\n'), context, 0) })
    paragraph = []
  }
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? ''
    if (markdown && line.trimStart().startsWith('```')) {
      flush()
      const code: string[] = []
      index++
      while (index < lines.length && (lines[index] ?? '').trim() !== '```') {
        code.push(lines[index] ?? '')
        index++
      }
      blocks.push({ type: 'code_block', text: code.join('\n') })
    } else if (line.trim() === '') flush()
    else paragraph.push(line)
  }
  flush()
  return blocks
}

interface Context {
  readonly markdown: boolean
  readonly mentions: ReadonlySet<string>
}

/** Inline tokens of one paragraph (or of a strong / em span at `depth`). */
function inline(text: string, context: Context, depth: number): InlineToken[] {
  const scan = new Scanner(text)
  const out: InlineToken[] = []
  let plain = ''
  const push = (token: InlineToken): void => {
    if (plain !== '') out.push({ type: 'text', text: plain })
    plain = ''
    out.push(token)
  }
  let i = 0
  while (i < text.length) {
    const char = text[i] ?? ''
    if (char === '\n') {
      push({ type: 'break' })
      i++
      continue
    }
    if (char === '<' && text[i + 1] === '@') {
      const end = scan.closing('>', i + 2)
      const id = end === undefined || end - i > 131 ? undefined : text.slice(i + 2, end)
      if (
        end !== undefined &&
        id !== undefined &&
        MENTION_ID.test(id) &&
        context.mentions.has(id)
      ) {
        push({ type: 'mention', id })
        i = end + 1
        continue
      }
    }
    if (context.markdown) {
      const span = markdownSpan(text, scan, i, context, depth)
      if (span !== undefined) {
        push(span.token)
        i = span.end
        continue
      }
      if (char === '\\' && i + 1 < text.length && /[\\`*_[\]()<>]/.test(text[i + 1] ?? '')) {
        plain += text[i + 1]
        i += 2
        continue
      }
    }
    plain += char
    i++
  }
  if (plain !== '') out.push({ type: 'text', text: plain })
  return out
}

/** A Markdown span starting at `i`, or `undefined` when there is none (the character is text). */
function markdownSpan(
  text: string,
  scan: Scanner,
  i: number,
  context: Context,
  depth: number,
): { readonly token: InlineToken; readonly end: number } | undefined {
  const char = text[i]
  if (char === '`') {
    const close = scan.closing('`', i + 1)
    if (close === undefined || close === i + 1) return undefined
    return { token: { type: 'code', text: text.slice(i + 1, close) }, end: close + 1 }
  }
  if (char === '*' && text[i + 1] === '*' && depth < MAX_DEPTH) {
    const close = scan.closing('**', i + 2)
    if (close === undefined || close === i + 2) return undefined
    const children = inline(text.slice(i + 2, close), context, depth + 1)
    return { token: { type: 'strong', children }, end: close + 2 }
  }
  if ((char === '_' || char === '*') && depth < MAX_DEPTH && opensEmphasis(text, i)) {
    const close = scan.emphasis(char, i + 1)
    if (close === undefined) return undefined
    const children = inline(text.slice(i + 1, close), context, depth + 1)
    return { token: { type: 'em', children }, end: close + 1 }
  }
  if (char === '[') {
    const labelEnd = scan.closing(']', i + 1)
    if (labelEnd === undefined || text[labelEnd + 1] !== '(') return undefined
    const hrefEnd = scan.closing(')', labelEnd + 2)
    if (hrefEnd === undefined) return undefined
    const label = text.slice(i + 1, labelEnd)
    const href = safeHref(text.slice(labelEnd + 2, hrefEnd))
    if (href === undefined || label.trim() === '' || label.includes('\n')) return undefined
    return { token: { type: 'link', href, text: label }, end: hrefEnd + 1 }
  }
  return undefined
}

/** `_` / `*` opens emphasis at a word start (not inside `snake_case`) before a non-space. */
function opensEmphasis(text: string, i: number): boolean {
  const before = i === 0 ? ' ' : (text[i - 1] ?? ' ')
  const after = text[i + 1] ?? ' '
  return !/[A-Za-z0-9]/.test(before) && !/\s/.test(after) && after !== text[i]
}

/**
 * Where the next closing marker is, answered in O(1) per opener from tables built once per text
 * (lazily, one backward pass each). Searching forward from every unmatched opener instead costs a
 * window per opener: a body of ten thousand `[` then takes seconds in every reader's browser.
 */
class Scanner {
  readonly #text: string
  readonly #tables = new Map<string, Int32Array>()

  constructor(text: string) {
    this.#text = text
  }

  /** The index of `marker` at or after `from`, within {@link SPAN_WINDOW}, or `undefined`. */
  closing(marker: string, from: number): number | undefined {
    const text = this.#text
    return this.#within(
      this.#next(marker, (index) => text.startsWith(marker, index)),
      from,
    )
  }

  /**
   * The closing `_` / `*` of emphasis at or after `from + 1`: after a non-space, not followed by a
   * letter or digit, on the same line, within the window.
   */
  emphasis(marker: string, from: number): number | undefined {
    const text = this.#text
    const close = this.#within(
      this.#next(
        `em${marker}`,
        (index) =>
          text[index] === marker &&
          !/\s/.test(text[index - 1] ?? ' ') &&
          !/[A-Za-z0-9]/.test(text[index + 1] ?? ' '),
      ),
      from + 1,
    )
    if (close === undefined) return undefined
    const newline = this.#within(
      this.#next('\n', (index) => text[index] === '\n'),
      from + 1,
    )
    return newline !== undefined && newline < close ? undefined : close
  }

  #within(table: Int32Array, from: number): number | undefined {
    if (from >= table.length) return undefined
    const index = table[from] ?? -1
    return index === -1 || index - from > SPAN_WINDOW ? undefined : index
  }

  /** `table[i]` = the first index `>= i` where `test` holds, or -1. */
  #next(key: string, test: (index: number) => boolean): Int32Array {
    let table = this.#tables.get(key)
    if (table === undefined) {
      table = new Int32Array(this.#text.length)
      let next = -1
      for (let index = this.#text.length - 1; index >= 0; index--) {
        if (test(index)) next = index
        table[index] = next
      }
      this.#tables.set(key, table)
    }
    return table
  }
}

/**
 * A link target the UI may put in an `href`, or `undefined`: `https:`, `http:` and `mailto:`
 * URLs (no credentials) and app paths (`/invoices/1`, never `//host` or `/\host`). Control
 * characters, spaces and backslashes anywhere refuse it, so `java\tscript:` and similar tricks
 * can't turn into a scheme a browser would run.
 *
 * @example
 * safeHref('https://example.com/a') // 'https://example.com/a'
 * safeHref('javascript:alert(1)') // undefined
 */
export function safeHref(raw: string): string | undefined {
  const href = raw.trim()
  if (href === '' || href.length > MAX_HREF) return undefined
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point.
  if (/[\u0000- \u007f-\u009f\\<>"'`]/.test(href)) return undefined
  if (href.startsWith('/')) return href.startsWith('//') ? undefined : href
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]{0,15}):/.exec(href)?.[1]?.toLowerCase()
  if (scheme !== 'https' && scheme !== 'http' && scheme !== 'mailto') return undefined
  // Exactly two slashes and a host: `https:///host` and `https:/host` are repaired by URL parsers
  // in different ways, and a link must mean the same thing to every reader.
  if (scheme !== 'mailto' && !/^[A-Za-z]+:\/\/[^/]/.test(href)) return undefined
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return undefined
  }
  if (url.protocol !== `${scheme}:`) return undefined
  if (scheme !== 'mailto' && (url.username !== '' || url.password !== '' || url.hostname === ''))
    return undefined
  return href
}
