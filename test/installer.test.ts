/**
 * The installer through the framework's real installer kit (staged, transactional writes), on a
 * skeleton-shaped app: what it writes, tenancy detection, idempotence, and a clean uninstall.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { replayInSandbox } from '@strutvane/framework/database'
import { checkIdempotent, runInstaller } from '@strutvane/framework/devkit'
import { describe, expect, it } from 'vitest'
import {
  CONFIG_PATH,
  CONFIG_SOURCE,
  MIGRATION_FILE_NAME,
  MIGRATION_PATH,
  migrationSource,
  POLICY_PATH,
  POLICY_SOURCE,
} from '../src/install/stubs.ts'
import installerDefault, { installer } from '../src/installer.ts'
import { tempDir } from './helpers/app.ts'

const PROVIDERS = `// The service providers that run at boot.
import type { AnyProvider } from '@strutvane/framework'
import { AppServiceProvider } from '../app/providers/app.provider.ts'

const providers: readonly AnyProvider[] = [AppServiceProvider]

export default providers
`

const CONFIG_INDEX = `import type { ConfigFiles } from '@strutvane/framework'
import app from './app.ts'

export default { app } satisfies ConfigFiles
`

/** The skeleton's own config/tenancy.ts (its comment mentions `enabled: true`). */
const TENANCY = (
  enabled: boolean,
  column = 'tenant_id',
): string => `// Teams are off. The installer writes \`enabled: true\` when you answer yes to teams.
/* enabled: true in a block comment too */
export default {
  enabled: ${enabled},
  column: '${column}',
}
`

function skeleton(tenancy?: boolean, column?: string): string {
  const root = tempDir('comments-install-')
  for (const dir of [
    'bootstrap',
    'config',
    join('database', 'migrations'),
    join('app', 'policies'),
  ])
    mkdirSync(join(root, dir), { recursive: true })
  writeFileSync(join(root, 'bootstrap', 'providers.ts'), PROVIDERS)
  writeFileSync(join(root, 'config', 'index.ts'), CONFIG_INDEX)
  if (tenancy !== undefined)
    writeFileSync(join(root, 'config', 'tenancy.ts'), TENANCY(tenancy, column))
  writeFileSync(join(root, '.env'), 'APP_NAME=Blog\n')
  writeFileSync(join(root, '.env.example'), 'APP_NAME=\n')
  writeFileSync(join(root, 'package.json'), '{ "name": "blog", "private": true }\n')
  return root
}

const read = (root: string, path: string): string => readFileSync(join(root, path), 'utf8')

describe('installer', () => {
  it('writes config, policy, migration, env keys and lists the provider and config', async () => {
    const root = skeleton()
    const result = await runInstaller(installer, { projectRoot: root })
    expect(result.committed).toBe(true)
    expect(read(root, CONFIG_PATH)).toBe(CONFIG_SOURCE)
    expect(read(root, POLICY_PATH)).toBe(POLICY_SOURCE)
    expect(read(root, MIGRATION_PATH)).toContain("'comments'")
    expect(read(root, MIGRATION_PATH)).toContain("'comment_reactions'")
    expect(read(root, MIGRATION_PATH)).not.toContain('t.tenant(')
    expect(read(root, '.env')).toMatch(/^COMMENTS_ENABLED=true$/m)
    expect(read(root, '.env.example')).toMatch(/^COMMENTS_MAX_LENGTH=5000$/m)
    expect(read(root, 'bootstrap/providers.ts')).toContain(
      "import { CommentsServiceProvider } from '@strutvane/comments/provider'",
    )
    expect(read(root, 'bootstrap/providers.ts')).toMatch(
      /\[AppServiceProvider, CommentsServiceProvider\]/,
    )
    expect(read(root, 'config/index.ts')).toContain("import comments from './comments.ts'")
    expect(installerDefault).toBe(installer)
  })

  it('detects tenancy from config/tenancy.ts, ignoring comments; an answer wins', async () => {
    const on = skeleton(true)
    await runInstaller(installer, { projectRoot: on })
    expect(read(on, MIGRATION_PATH)).toContain("t.tenant('tenant_id')")
    expect(read(on, MIGRATION_PATH)).toContain(
      "t.index(['tenant_id', 'subject_type', 'subject_id'])",
    )
    const off = skeleton(false)
    await runInstaller(installer, { projectRoot: off })
    expect(read(off, MIGRATION_PATH)).not.toContain('t.tenant(')
    const forced = skeleton(false)
    await runInstaller(installer, { projectRoot: forced, answers: { tenancy: true } })
    expect(read(forced, MIGRATION_PATH)).toContain("t.tenant('tenant_id')")
    const refused = skeleton(true)
    await runInstaller(installer, { projectRoot: refused, answers: { tenancy: false } })
    expect(read(refused, MIGRATION_PATH)).not.toContain('t.tenant(')
  })

  it('reads the JSON-style config/tenancy.ts the installer writes (teams apps)', async () => {
    // create-strutvane writes `"enabled": true`; 0.1.x missed it and built a non-tenant table.
    const root = skeleton()
    writeFileSync(
      join(root, 'config', 'tenancy.ts'),
      '// Teams.\nexport default {\n  "enabled": true,\n  "column": "tenant_id",\n  "resolver": "switcher"\n}\n',
    )
    await runInstaller(installer, { projectRoot: root })
    expect(read(root, MIGRATION_PATH)).toContain("t.tenant('tenant_id')")
    const replay = await replayInSandbox(join(root, 'database', 'migrations'))
    const table = replay.state.tables.find((t) => t.name === 'comments')
    expect(table?.columns.find((c) => c.tenant === true)?.name).toBe('tenant_id')
  })

  it('uses the app’s tenant column', async () => {
    const root = skeleton(true, 'team_id')
    await runInstaller(installer, { projectRoot: root })
    expect(read(root, MIGRATION_PATH)).toContain("t.tenant('team_id')")
    const replay = await replayInSandbox(join(root, 'database', 'migrations'))
    for (const name of ['comments', 'comment_reactions']) {
      const table = replay.state.tables.find((t) => t.name === name)
      expect(table?.columns.find((c) => c.tenant === true)?.name).toBe('team_id')
    }
    expect(() => migrationSource(true, "x'); drop")).toThrow(/lowercase column name/)
  })

  it('is idempotent and keeps the app’s own files', async () => {
    const root = skeleton()
    writeFileSync(join(root, CONFIG_PATH), '// mine\nexport default {}\n')
    await runInstaller(installer, { projectRoot: root })
    expect(read(root, CONFIG_PATH)).toBe('// mine\nexport default {}\n')
    expect(await checkIdempotent(installer, { projectRoot: root })).toEqual([])
  })

  it('uninstalls the provider, config entry and env keys, and keeps files and data', async () => {
    const root = skeleton()
    await runInstaller(installer, { projectRoot: root })
    await runInstaller(installer, { projectRoot: root, mode: 'uninstall' })
    expect(read(root, 'bootstrap/providers.ts')).toBe(PROVIDERS)
    expect(read(root, 'config/index.ts')).toBe(CONFIG_INDEX)
    expect(read(root, '.env')).not.toContain('COMMENTS_')
    expect(read(root, MIGRATION_PATH)).toContain("'comments'")
    expect(read(root, POLICY_PATH)).toBe(POLICY_SOURCE)
  })

  it.each([false, true])(
    'the written migration replays in the framework sandbox (tenancy %s)',
    async (tenancy) => {
      const root = skeleton(tenancy)
      await runInstaller(installer, { projectRoot: root })
      const replay = await replayInSandbox(join(root, 'database', 'migrations'))
      for (const name of ['comments', 'comment_reactions']) {
        const table = replay.state.tables.find((t) => t.name === name)
        expect(table?.internal).toBe(true)
        expect(table?.columns.some((c) => c.tenant === true)).toBe(tenancy)
      }
      expect(replay.migrations.map((m) => m.name)).toEqual([
        MIGRATION_FILE_NAME.replace(/\.ts$/, ''),
      ])
    },
  )

  it('writes a config that resolves, and a policy that denies', async () => {
    const { resolveSettings } = await import('../src/settings.ts')
    // Inside the package (not the OS temp folder), so the files' framework imports resolve.
    const dir = mkdtempSync(join(import.meta.dirname, '.generated-'))
    try {
      writeFileSync(join(dir, 'comments.ts'), CONFIG_SOURCE)
      writeFileSync(join(dir, 'comment.policy.ts'), POLICY_SOURCE)
      const config = (await import(pathToFileURL(join(dir, 'comments.ts')).href)) as {
        default: { build(env: unknown): unknown }
      }
      const env = {
        boolean: (_key: string, fallback: boolean) => fallback,
        integer: (_key: string, fallback: number) => fallback,
      }
      expect(() => resolveSettings(config.default.build(env))).not.toThrow()
      const policy = (await import(pathToFileURL(join(dir, 'comment.policy.ts')).href)) as {
        default: new () => { moderate(user: unknown, context: unknown): boolean }
      }
      expect(new policy.default().moderate({ id: '1', roles: ['moderator'] }, {})).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
