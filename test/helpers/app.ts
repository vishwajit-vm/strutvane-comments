/**
 * Shared test setup: a real booted v2 `Application` with the comments provider, a real database
 * (SQLite through `node:sqlite`, or PGlite: real PostgreSQL in WebAssembly), the app's migrations,
 * the installer's own comments migration and the framework's notifications table replayed through
 * the framework's real migration sandbox and run with its real migrator (so the tenant variant
 * gets the ADR-0007 row-level-security policies on PostgreSQL).
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import {
  Application,
  type AuthUser,
  DatabaseConnectionToken,
  defineConfig,
  notificationsTableMigration,
  type Policy,
  PolicyRegistryToken,
  ServiceProvider,
} from '@strutvane/framework'
import {
  type Actor,
  HTTP_HOOKS,
  type HttpRequestHookPayload,
  type LogFields,
  type Logger,
  type LogLevel,
} from '@strutvane/framework/contracts'
import { type Clock, ClockToken, HooksToken, LoggerToken } from '@strutvane/framework/core'
import {
  Connection,
  Model,
  pgliteDriver,
  registerSchema,
  replayInSandbox,
  runMigrations,
  runWithoutTenant,
  runWithTenant,
  sql,
  sqliteDriver,
  unsafeRaw,
} from '@strutvane/framework/database'
import { afterEach } from 'vitest'
import { MIGRATION_FILE_NAME, migrationSource } from '../../src/install/stubs.ts'
import { CommentsServiceProvider } from '../../src/provider.ts'
import { type FindableModel, modelResolver, SubjectResolverToken } from '../../src/subjects.ts'

/** A model class over `table`, as an app would declare it (`Model('invoices')`). */
export function plainClass(table: string): FindableModel {
  return (Model as unknown as (table: string) => FindableModel)(table)
}

/** A generated 32-byte key (never a fixed test value). */
export const APP_KEY: string = `base64:${randomBytes(32).toString('base64')}`

/** Tenant ids (the framework requires UUIDs). */
export const TENANT_A = '01937e2a-0000-7000-8000-00000000000a'
export const TENANT_B = '01937e2a-0000-7000-8000-00000000000b'

/** A logger that keeps every entry. */
export class MemoryLogger implements Logger {
  readonly entries: { level: LogLevel; message: string; fields: LogFields | undefined }[] = []
  trace(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'trace', message, fields })
  }
  debug(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'debug', message, fields })
  }
  info(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'info', message, fields })
  }
  warn(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'warn', message, fields })
  }
  error(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'error', message, fields })
  }
  fatal(message: string, fields?: LogFields): void {
    this.entries.push({ level: 'fatal', message, fields })
  }
  child(): Logger {
    return this
  }
  isLevelEnabled(): boolean {
    return true
  }
  async flush(): Promise<void> {}
  /** Messages at one level. */
  messages(level: LogLevel): string[] {
    return this.entries.filter((e) => e.level === level).map((e) => e.message)
  }
}

/** A clock that only moves when told to. */
export class StepClock implements Clock {
  #now: number
  constructor(start: number = Date.UTC(2026, 11, 13, 10, 0, 0)) {
    this.#now = start
  }
  now(): number {
    return this.#now
  }
  advance(ms: number): void {
    this.#now += ms
  }
}

const temps: string[] = []
const cleanups: (() => Promise<void>)[] = []

/** A fresh temp folder, removed after the test. */
export function tempDir(prefix = 'comments-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined)
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/**
 * An actor for `call()`; `tenantId` becomes the request's tenant (the test hook below) and
 * `team` an attribute the user policy reads.
 */
export function actor(
  id: string,
  roles: readonly string[] = ['member'],
  tenantId?: string,
  team = 'red',
): Actor {
  return {
    id,
    type: 'user',
    roles: [...roles],
    attrs: { team },
    ...(tenantId === undefined ? {} : { tenantId }),
  } as Actor
}

const rolesOf = (user: AuthUser | null): readonly string[] =>
  user === null ? [] : ((user as Actor).roles ?? [])

/**
 * The invoice policy: admins, members and auditors view (and the owner); admins, members and the
 * owner comment; auditors only read.
 */
export const invoicePolicy: Policy<Record<string, unknown>> & {
  comment(user: AuthUser | null, invoice: Record<string, unknown>): boolean
} = {
  view(user, invoice) {
    if (user === null) return false
    const roles = rolesOf(user)
    return (
      roles.includes('admin') ||
      roles.includes('member') ||
      roles.includes('auditor') ||
      invoice['owner_id'] === String(user.id)
    )
  },
  comment(user, invoice) {
    if (user === null) return false
    const roles = rolesOf(user)
    return (
      roles.includes('admin') || roles.includes('member') || invoice['owner_id'] === String(user.id)
    )
  },
}

/** The user policy: you may see (and so mention) people of your own team. */
export const userPolicy: Policy<Record<string, unknown>> = {
  view(actorUser, user) {
    if (actorUser === null) return false
    return (actorUser as Actor).attrs['team'] === user['team']
  },
}

/** The moderation policy: moderators moderate. */
export const commentPolicy: Policy<unknown> & { moderate(user: AuthUser | null): boolean } = {
  moderate(user) {
    return rolesOf(user).includes('moderator')
  },
}

/** Notes: any signed-in user views and comments (a global table in the tenancy variant). */
export const notePolicy: Policy<unknown> & { comment(user: AuthUser | null): boolean } = {
  view: (user) => user !== null,
  comment: (user) => user !== null,
}

const APP_TABLES = (
  tenancy: boolean,
): string => `import { migration } from '@strutvane/framework/schema'
export default migration({
  up(schema) {
    schema.create('users', (t) => {
      t.id()
      t.string('name')
      t.string('team')
    }, { global: true })
    schema.create('invoices', (t) => {
      t.id()
${tenancy ? '      t.tenant()\n' : ''}      t.string('number')
      t.string('owner_id').nullable()
      t.softDeletes()
    })
    schema.create('notes', (t) => {
      t.id()
      t.string('text')
    }${tenancy ? ', { global: true }' : ''})
  },
  down(schema) {
    schema.dropIfExists('notes')
    schema.dropIfExists('invoices')
    schema.dropIfExists('users')
  },
})
`

type Replay = Awaited<ReturnType<typeof replayInSandbox>>
const replays = new Map<boolean, Promise<Replay>>()

/** The replayed migrations for a variant (the sandbox runs once per variant per file). */
function replayFor(tenancy: boolean): Promise<Replay> {
  let found = replays.get(tenancy)
  if (found === undefined) {
    found = (async () => {
      const dir = mkdtempSync(join(tmpdir(), 'comments-migrations-'))
      writeFileSync(join(dir, '2026_01_01_000000_create_app_tables.ts'), APP_TABLES(tenancy))
      writeFileSync(join(dir, MIGRATION_FILE_NAME), migrationSource(tenancy))
      writeFileSync(
        join(dir, '2026_12_14_000000_create_notifications_table.ts'),
        notificationsTableMigration({
          table: 'notifications',
          tenantColumn: tenancy ? 'tenant_id' : undefined,
        }),
      )
      try {
        // 60 s instead of the default 10 s: on a loaded machine (a shared laptop, a busy CI runner)
        // the sandbox child alone can take longer than 10 s to start, which failed whole suites.
        return await replayInSandbox(dir, { timeoutMs: 60_000 })
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })()
    replays.set(tenancy, found)
  }
  return found
}

/** Database engines the suites run on. */
export type EngineName = 'sqlite' | 'pglite'

/** Options for {@link commentsApp}. */
export interface CommentsAppOptions {
  readonly engine?: EngineName
  readonly tenancy?: boolean
  /** `config/comments.ts`; default: invoices and notes. `null` for no config at all. */
  readonly settings?: Readonly<Record<string, unknown>> | null
  /** Policies registered explicitly (default: Invoice, Note, User, Comment above). */
  readonly policies?: Readonly<Record<string, Policy<never>>>
  /** Run as a non-owner role after migrating (PostgreSQL: row-level security applies). */
  readonly runtimeRole?: boolean
  /** Extra bindings before boot. */
  readonly before?: (app: Application) => void
  /**
   * How subjects and users are loaded: the app's own classes through `SubjectResolverToken`
   * (`models`, default; `classes` overrides some), or nothing bound (`none`: config decides).
   */
  readonly resolver?: 'models' | 'none'
  /** Tenancy only as `config/tenancy.ts` (the skeleton's layout), not in the config tree. */
  readonly tenancyFile?: boolean
  /** Model classes for the resolver, by table (default: plain classes for every app table). */
  readonly classes?: Readonly<Record<string, FindableModel>>
}

/** What {@link commentsApp} returns. */
export interface CommentsApp {
  readonly app: Application
  readonly logger: MemoryLogger
  readonly clock: StepClock
  readonly connection: Connection
  /** Call the app's API as `actor` (anonymous by default). */
  call(
    method: string,
    path: string,
    init?: {
      readonly actor?: Actor | null
      readonly body?: unknown
      readonly raw?: string
      readonly headers?: Readonly<Record<string, string>>
      readonly csrf?: boolean
    },
  ): Promise<Response>
  /** Call and parse JSON. */
  json(
    method: string,
    path: string,
    init?: Parameters<CommentsApp['call']>[2],
  ): Promise<{ status: number; body: Record<string, unknown>; headers: Headers }>
  /** Every row of a table, oldest first, read as the owner (no tenant scope). */
  rows(table: string): Promise<Record<string, unknown>[]>
  /** Create a row through the ORM, in `tenant` when given. */
  create(
    table: string,
    values: Readonly<Record<string, unknown>>,
    tenant?: string,
  ): Promise<Record<string, unknown>>
}

const DEFAULT_SETTINGS = { subjects: { invoices: {}, notes: {} } }

type UntypedModel = (table: string) => {
  forceCreate(input: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>>
}

/** A real Application with the comments provider, booted (APP_ENV=testing). */
export async function commentsApp(options: CommentsAppOptions = {}): Promise<CommentsApp> {
  const tenancy = options.tenancy ?? false
  const engine = options.engine ?? 'sqlite'
  const basePath = tempDir('comments-app-')
  mkdirSync(join(basePath, 'storage', 'framework'), { recursive: true })
  mkdirSync(join(basePath, 'storage', 'logs'), { recursive: true })
  if (options.tenancyFile === true) {
    mkdirSync(join(basePath, 'config'), { recursive: true })
    writeFileSync(
      join(basePath, 'config', 'tenancy.ts'),
      `export default { enabled: ${tenancy}, column: 'tenant_id' }\n`,
    )
  }
  const replay = await replayFor(tenancy)
  const connection =
    engine === 'sqlite'
      ? new Connection(sqliteDriver(':memory:'))
      : new Connection(pgliteDriver(await PGlite.create()))
  cleanups.push(() => connection.close())
  await runMigrations(connection, replay)
  if (options.runtimeRole === true && engine === 'pglite') {
    await runWithoutTenant('test setup', async () => {
      await connection.run(sql`CREATE ROLE app_runtime NOLOGIN`)
      await connection.run(sql`GRANT USAGE ON SCHEMA public TO app_runtime`)
      await connection.run(
        sql`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime`,
      )
      await connection.run(
        sql`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_runtime`,
      )
      await connection.run(sql`SET ROLE app_runtime`)
    })
  }
  registerSchema({
    version: 1,
    tables: Object.fromEntries(replay.state.tables.map((table) => [table.name, table])),
  })
  const policies = options.policies ?? {
    Invoice: invoicePolicy,
    Note: notePolicy,
    User: userPolicy,
    Comment: commentPolicy,
  }
  class TestProvider extends ServiceProvider {
    override boot(app: Application): void {
      // The auth package's job in a real app: the actor's tenant becomes the request's tenant.
      app.make(HooksToken).on(
        HTTP_HOOKS.request,
        (payload) => {
          const p = payload as HttpRequestHookPayload
          const tenantId = (p.actor as { tenantId?: string } | null)?.tenantId
          if (tenantId === undefined) return undefined
          return { ...p, tenant: { id: tenantId } } as HttpRequestHookPayload
        },
        { name: 'test.tenant' },
      )
      const registry = app.make(PolicyRegistryToken)
      for (const [name, policy] of Object.entries(policies)) registry.register({ name }, policy)
    }
  }
  const settings = options.settings === undefined ? DEFAULT_SETTINGS : options.settings
  const app = Application.configure({
    basePath,
    env: { APP_ENV: 'testing', APP_KEY, APP_URL: 'http://localhost' },
  })
    .withConfig({
      app: defineConfig(() => ({
        name: 'comments',
        env: 'testing',
        debug: false,
        url: 'http://localhost',
        key: APP_KEY,
      })),
      ...(options.tenancyFile === true
        ? {}
        : { tenancy: defineConfig(() => ({ enabled: tenancy, column: 'tenant_id' })) }),
      ...(settings === null ? {} : { comments: defineConfig(() => settings) }),
    })
    .withProviders([CommentsServiceProvider, TestProvider])
    .create()
  const logger = new MemoryLogger()
  const clock = new StepClock()
  app.container.value(LoggerToken, logger)
  app.container.value(ClockToken, clock)
  app.container.value(DatabaseConnectionToken, connection)
  if ((options.resolver ?? 'models') === 'models')
    app.container.value(
      SubjectResolverToken,
      modelResolver({
        invoices: plainClass('invoices'),
        notes: plainClass('notes'),
        users: plainClass('users'),
        ...options.classes,
      }),
    )
  options.before?.(app)
  await app.boot()
  cleanups.push(async () => {
    await app.shutdown()
  })
  const call: CommentsApp['call'] = (method, path, init = {}) => {
    const { actor: who = null, body, raw, headers = {}, csrf = false } = init
    const text = raw ?? (body === undefined ? undefined : JSON.stringify(body))
    return app.handle(
      new Request(`http://localhost${path}`, {
        method,
        ...(text === undefined
          ? { headers }
          : { body: text, headers: { 'content-type': 'application/json', ...headers } }),
      }),
      { testing: { withoutCsrf: !csrf, ...(who === null ? {} : { actor: who }) } },
    )
  }
  return {
    app,
    logger,
    clock,
    connection,
    call,
    async json(method, path, init) {
      const response = await call(method, path, init)
      const text = await response.text()
      return {
        status: response.status,
        headers: response.headers,
        body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
      }
    },
    async rows(table) {
      const result = await runWithoutTenant('test inspection', () =>
        connection.run(
          unsafeRaw('test inspection', sql`SELECT * FROM ${sql.id(table)} ORDER BY 1`),
        ),
      )
      return result.rows.map((row) => ({ ...row }))
    },
    async create(table, values, tenant) {
      const make = () => (Model as unknown as UntypedModel)(table).forceCreate(values)
      const row = await app.run(() =>
        tenant === undefined ? runWithoutTenant('test seed', make) : runWithTenant(tenant, make),
      )
      return { ...row }
    },
  }
}
