/**
 * Type-level tests: misuse of the public API fails to compile.
 */
import { describe, expectTypeOf, it } from 'vitest'
import { CommentsProblem, type CommentsProblemCode } from '../src/errors.ts'
import type { InlineToken } from '../src/markdown.ts'
import type { MentionResolver } from '../src/mentions.ts'
import type { Reaction } from '../src/names.ts'
import type { CommentView } from '../src/service.ts'
import type { CommentFormat } from '../src/settings.ts'

describe('public types', () => {
  it('reactions, formats and codes are closed unions', () => {
    expectTypeOf<Reaction>().toEqualTypeOf<
      'thumbs_up' | 'thumbs_down' | 'laugh' | 'hooray' | 'confused' | 'heart' | 'rocket' | 'eyes'
    >()
    expectTypeOf<CommentFormat>().toEqualTypeOf<'text' | 'markdown'>()
    // @ts-expect-error: not a problem code
    const bad = new CommentsProblem('comments_whatever')
    expectTypeOf(bad.code).toEqualTypeOf<CommentsProblemCode>()
    // @ts-expect-error: not a reaction
    const wrong: Reaction = 'thumbsup'
    expectTypeOf(wrong).not.toBeAny()
  })

  it('views and tokens are read-only', () => {
    const view = {} as CommentView
    // @ts-expect-error: readonly
    view.body = 'x'
    const token = { type: 'text', text: 'a' } as InlineToken
    // @ts-expect-error: a text token has no href
    expectTypeOf(token.href).toBeString()
  })

  it('a resolver returns ids', () => {
    // @ts-expect-error: must return a promise of ids
    const resolver: MentionResolver = { resolve: () => ['1'] }
    expectTypeOf(resolver).not.toBeAny()
  })
})
