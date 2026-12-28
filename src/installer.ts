/**
 * `@strutvane/comments/installer`: what `node strut install:comments` (and
 * `node strut add comments`) does to an app. Declared in package.json `strutvane.installer`.
 *
 * Install:
 * 1. writes `config/comments.ts` and `app/policies/comment.policy.ts` (never overwriting yours);
 * 2. writes the `create_comments_tables` migration (fixed name: installing twice never makes a
 *    second copy), with the tenant column when the app has tenancy (`--tenancy` /
 *    `--no-tenancy`, else `config/tenancy.ts` saying `enabled: true`);
 * 3. adds `COMMENTS_ENABLED=true` and `COMMENTS_MAX_LENGTH=5000` to `.env` and `.env.example`;
 * 4. lists `CommentsServiceProvider` in `bootstrap/providers.ts` and `comments` in
 *    `config/index.ts` (the devkit's `AppPatcher`: a file it doesn't recognise is left alone and
 *    the lines to add are printed);
 * 5. prints what to add to a record's policy (`comment`) and how mentions are granted.
 *
 * Every step is idempotent and independent of other packages, so the install order never changes
 * the result (ECOSYSTEM rule 3).
 *
 * Uninstall removes the provider, the config-index entry and the env keys, and keeps the config
 * file, the policy, the migration and the tables (dropping people's comments is a decision for a
 * migration, never a side effect).
 *
 * @module
 */
import type { DevkitInstallContext, DevkitInstaller } from '@strutvane/framework/devkit'
import {
  CONFIG_PATH,
  CONFIG_SOURCE,
  MIGRATION_PATH,
  migrationSource,
  POLICY_PATH,
  POLICY_SOURCE,
} from './install/stubs.ts'

const ENV_KEYS = ['COMMENTS_ENABLED', 'COMMENTS_MAX_LENGTH'] as const
const PROVIDER = { specifier: '@strutvane/comments/provider', name: 'CommentsServiceProvider' }
const CONFIG = { specifier: './comments.ts', name: 'comments' }

/**
 * The installer (see the module docs).
 *
 * @example
 * await runInstaller(installer, { projectRoot: '/srv/shop', answers: { tenancy: true } })
 */
export const installer: DevkitInstaller = {
  name: '@strutvane/comments',
  description: 'Comments: config, moderation policy, comments migration and provider',
  async install(ctx: DevkitInstallContext): Promise<void> {
    await writeOnce(ctx, CONFIG_PATH, CONFIG_SOURCE)
    await writeOnce(ctx, POLICY_PATH, POLICY_SOURCE)
    if (!(await ctx.fs.exists(MIGRATION_PATH))) {
      const { tenancy, column } = await tenancyOf(ctx)
      await ctx.fs.write(MIGRATION_PATH, migrationSource(tenancy, column))
      if (tenancy)
        ctx.log.info(
          'Tenancy is on: the comments tables get a tenant column (and row-level security on PostgreSQL).',
        )
    }
    await ctx.env.add('Comments (@strutvane/comments)', [
      {
        key: 'COMMENTS_ENABLED',
        value: 'true',
        comment: 'Serve the comments API for the records listed in config/comments.ts',
      },
      { key: 'COMMENTS_MAX_LENGTH', value: '5000', comment: 'Longest comment, in characters' },
    ])
    await ctx.app.addProvider(PROVIDER)
    await ctx.app.addConfig(CONFIG)
    ctx.log.info('Run `node strut migrate` to create the comments tables.')
    ctx.log.info(
      'List the tables that take comments under subjects in config/comments.ts, then allow writing in each model policy: comment(user, record) { return this.view(user, record) }',
    )
    ctx.log.info(
      "Load those records (and users) with your own models, so their scopes apply: in a provider's register(), app.container.value(SubjectResolverToken, modelResolver({ invoices: Invoice, users: User })).",
    )
    ctx.log.info(
      'Mentions follow app/policies/user.policy.ts (view by default, scoped to the team); moderators are set in app/policies/comment.policy.ts.',
    )
  },
  async uninstall(ctx: DevkitInstallContext): Promise<void> {
    await ctx.app.removeProvider(PROVIDER)
    await ctx.app.removeConfig(CONFIG)
    await ctx.env.remove(ENV_KEYS)
    ctx.log.info(
      `Kept ${CONFIG_PATH}, ${POLICY_PATH}, the migration and the comments tables. Remove them yourself if you no longer need them.`,
    )
  },
}

export default installer

async function writeOnce(ctx: DevkitInstallContext, path: string, source: string): Promise<void> {
  if (await ctx.fs.exists(path)) ctx.log.info(`${path} exists; kept as it is.`)
  else await ctx.fs.write(path, source)
}

/**
 * Does the app use tenancy, and with which column? An explicit answer (`--tenancy` /
 * `--no-tenancy`) wins; otherwise `config/tenancy.ts` (plain data in the skeleton) saying
 * `enabled: true`, and its `column` (default `tenant_id`).
 */
async function tenancyOf(
  ctx: DevkitInstallContext,
): Promise<{ readonly tenancy: boolean; readonly column: string }> {
  const exists = await ctx.fs.exists('config/tenancy.ts')
  // Comments first: the skeleton's own comment mentions enabled: true in prose.
  const code = exists
    ? (await ctx.fs.read('config/tenancy.ts'))
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:'"])\/\/.*$/gm, '$1')
    : ''
  const column = /\bcolumn\s*:\s*['"]([a-z][a-z0-9_]{0,62})['"]/.exec(code)?.[1] ?? 'tenant_id'
  const answer = ctx.answers['tenancy']
  const tenancy = typeof answer === 'boolean' ? answer : /\benabled\s*:\s*true\b/.test(code)
  return { tenancy, column }
}
