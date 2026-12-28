/**
 * Loading the records comments are about (subjects) and the users they mention, **through the
 * app's own model classes** whenever the app says which they are.
 *
 * **Why it matters:** a policy is written against the app's model. Its class can carry global
 * scopes (`static globalScopes = { published: … }`), accessors and casts that the policy relies
 * on: `view(user) { return user !== null }` is only safe when the class's scope has already hidden
 * drafts. A generic `Model(table)` over the same table has none of that, so a policy evaluated on
 * it could allow what the app's own API would never show. So:
 *
 * - **Recommended:** the app binds {@link SubjectResolverToken} in a provider's `register()`, with
 *   {@link modelResolver} and its own classes:
 *
 *   ```ts
 *   app.container.value(SubjectResolverToken, modelResolver({ invoices: Invoice, users: User }))
 *   ```
 *
 * - **Opt-in:** a subject (or `mentions`) with `plainRows: true` is loaded as a plain row of its
 *   table: only for models without global scopes, accessors or casts that their policy reads.
 *
 * A subject with neither stops the boot (fail closed), naming the table. The framework has no
 * table → model registry (still on 0.5.8; RFC §10 gap 1); when it does, this becomes automatic.
 *
 * @module
 */
import { type Token, token } from '@strutvane/framework/core'
import { keyValue } from './names.ts'
import { type RowModel, rowModel } from './orm.ts'

/**
 * Finds records by table and key, the way the app's own code would (its classes, its scopes).
 *
 * @example
 * const resolver: SubjectResolver = { has: (t) => t === 'invoices', find: (t, id) => Invoice.find(id) }
 */
export interface SubjectResolver {
  /** Does this resolver know `table`? */
  has(table: string): boolean
  /**
   * The record of `table` with key `id`, or `undefined` (missing, hidden by a scope, soft-deleted).
   * A throw is treated as "not found".
   */
  find(table: string, id: string | number): Promise<object | undefined>
}

/**
 * The app's resolver, when it binds one (before boot, in a provider's `register()`).
 *
 * @example
 * app.container.value(SubjectResolverToken, modelResolver({ invoices: Invoice }))
 */
export const SubjectResolverToken: Token<SubjectResolver> = token<SubjectResolver>(
  'strutvane.comments.subject-resolver',
)

/**
 * A model class as {@link modelResolver} uses it: anything with `query().find(key)` (every ORM
 * model class).
 *
 * @example
 * const Invoice: FindableModel = { query: () => ({ find: async (key) => undefined }) }
 */
export interface FindableModel {
  query(): { find(key: never): Promise<unknown> }
}

/**
 * A resolver over the app's own model classes, keyed by table: each record is loaded with
 * `Model.query().find(key)`, so its global scopes, soft deletes, accessors and casts apply.
 *
 * @example
 * modelResolver({ invoices: Invoice, users: User })
 */
export function modelResolver(models: Readonly<Record<string, FindableModel>>): SubjectResolver {
  const known = new Map(Object.entries(models))
  return {
    has: (table) => known.has(table),
    async find(table, id) {
      const model = known.get(table)
      if (model === undefined) return undefined
      const found: unknown = await model.query().find(id as never)
      return typeof found === 'object' && found !== null ? found : undefined
    },
  }
}

/**
 * The loader the package uses for one table: the app's resolver when it knows the table, else a
 * plain row when the table opted in, else `undefined` (the caller fails closed).
 *
 * @example
 * const load = loaderFor('invoices', resolver, false)
 */
export function loaderFor(
  table: string,
  resolver: SubjectResolver | undefined,
  plainRows: boolean,
): ((id: string) => Promise<object | undefined>) | undefined {
  if (resolver?.has(table) === true) return (id) => resolver.find(table, keyValue(id))
  if (!plainRows) return undefined
  let model: RowModel | undefined
  return async (id) => {
    model ??= rowModel(table)
    return model.query().find(keyValue(id))
  }
}
