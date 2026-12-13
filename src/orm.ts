/**
 * The one bridge from the framework's ORM to the narrow shapes this package uses.
 *
 * **Why a bridge?** `Model(table)` is typed against the app's generated `TableRegistry`, which a
 * package can't see (and must not augment: the app's own generated types declare `comments` too,
 * and two declarations would conflict). So the package calls `Model` through this one audited
 * cast and describes only the members it calls. At runtime it is the real ORM: tenant scope,
 * row-level security on PostgreSQL, casts, model events, the connection of the current app.
 *
 * @module
 */
import { type Connection, Model } from '@strutvane/framework/database'

/** A row as a model instance: its columns as properties, plus `save()`. */
export interface ModelRow {
  readonly [column: string]: unknown
  save(): Promise<unknown>
  forceDelete(): Promise<void>
}

/**
 * The query-builder members this package uses.
 *
 * @example
 * await Comments.query().where('subject_type', 'invoices').orderBy('id', 'asc').limit(51).get()
 */
export interface RowQuery {
  where(column: string, value: unknown): RowQuery
  where(column: string, operator: '<' | '<=' | '>' | '>=' | '=', value: unknown): RowQuery
  whereIn(column: string, values: readonly unknown[]): RowQuery
  orderBy(column: string, direction: 'asc' | 'desc'): RowQuery
  limit(count: number): RowQuery
  get(): Promise<ModelRow[]>
  first(): Promise<ModelRow | undefined>
  find(key: unknown): Promise<ModelRow | undefined>
}

/**
 * The model-class members this package uses.
 *
 * @example
 * await Comments.forceCreate({ body: 'Thanks' })
 */
export interface RowModel {
  readonly table: string
  query(): RowQuery
  forceCreate(input: Readonly<Record<string, unknown>>): Promise<ModelRow>
  transaction<T>(work: () => Promise<T>): Promise<T>
  /** The connection the model uses right now (the current app's). */
  connection(): Connection
  /** The table's facts from the app's schema snapshot (its columns; `tenant` marks the tenant column). */
  info(): { readonly columns: ReadonlyMap<string, { readonly tenant?: true }> }
}

type UntypedModel = (table: string, options?: Readonly<Record<string, unknown>>) => RowModel

/**
 * A model class for `table` (the real ORM `Model`), described by {@link RowModel}.
 *
 * @example
 * const Comments = rowModel('comments')
 */
export function rowModel(table: string, options?: Readonly<Record<string, unknown>>): RowModel {
  return (Model as unknown as UntypedModel)(table, options)
}

/**
 * A JSON column's value: parsed on some engines, text on others.
 *
 * @example
 * jsonValue('["7"]') // ['7']
 */
export function jsonValue(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

/**
 * A nullable text column as `string | undefined`.
 *
 * @example
 * textValue(null) // undefined
 */
export function textValue(value: unknown): string | undefined {
  return value === null || value === undefined ? undefined : String(value)
}

/**
 * A nullable integer column (epoch ms, ids) as `number | undefined`; engines return `bigint` or
 * text for `BIGINT`.
 *
 * @example
 * numberValue('1765620000000') // 1765620000000
 */
export function numberValue(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}
