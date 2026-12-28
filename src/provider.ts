/**
 * `@strutvane/comments/provider`: wires comments into an app. The installer lists
 * {@link CommentsServiceProvider} in `bootstrap/providers.ts`.
 *
 * It connects to the app only through the framework's public seams (integration map):
 *
 * - **HTTP:** the API, added with `app.addRoutes` under `path` in the `api` middleware group
 *   (CSRF for unsafe methods, `throttle:api`).
 * - **Container tokens:** consumes `PolicyRegistryToken`, `EventBusToken`, `LoggerToken`,
 *   `ClockToken`, `RateLimitStoreToken`, `NotificationManagerToken` and
 *   `NotificationsConfigToken`, and the app's `SubjectResolverToken` when bound; provides
 *   `CommentsToken` and, unless the app bound its own, `MentionResolverToken`.
 * - **Domain events:** emits `comments.mentioned`.
 *
 * Failure scenarios:
 * - **Invalid `config/comments.ts`:** the boot fails naming the setting (a typo in a security
 *   setting must not quietly fall back to something else).
 * - **A subject the app gave no way to load** (no `SubjectResolverToken` entry, no `plainRows`):
 *   the boot fails naming the table (policies must see the app's own model, `subjects.ts`).
 * - **`enabled: false`:** no route, no service.
 * - **No subject listed:** one warning at boot; every request answers 404.
 * - **Tables missing** (migration not run): requests answer `503 comments_unavailable`, logged by
 *   error name and code.
 * - **No notification manager** (an app that replaced it with nothing): mentions still emit the
 *   domain event; notifications are skipped.
 *
 * @module
 */
import {
  type Application,
  NotificationManagerToken,
  NotificationsConfigToken,
  PolicyRegistryToken,
  RateLimitStoreToken,
  ServiceProvider,
} from '@strutvane/framework'
import { ClockToken, EventBusToken, LoggerToken } from '@strutvane/framework/core'
import { currentTenant } from '@strutvane/framework/database'
import { configError } from './errors.ts'
import { createHandlers } from './http/handlers.ts'
import { createLimiter } from './limiter.ts'
import { MentionResolverToken, noMentions, policyMentionResolver } from './mentions.ts'
import { createMentionDispatcher, type MentionBus } from './notify.ts'
import { CommentsService } from './service.ts'
import { CONFIG_KEY, type CommentsSettings, resolveSettings } from './settings.ts'
import { CommentStore } from './store.ts'
import { loaderFor, SubjectResolverToken } from './subjects.ts'
import { CommentsToken } from './tokens.ts'

export { MentionResolverToken } from './mentions.ts'
export { modelResolver, SubjectResolverToken } from './subjects.ts'
export { CommentsToken } from './tokens.ts'

/**
 * The service provider (see the module docs).
 *
 * @example
 * // bootstrap/providers.ts
 * const providers: readonly AnyProvider[] = [AppServiceProvider, CommentsServiceProvider]
 */
export class CommentsServiceProvider extends ServiceProvider {
  #settings: CommentsSettings | undefined

  /** The resolved settings (after `register()`). */
  get settings(): CommentsSettings | undefined {
    return this.#settings
  }

  override register(app: Application): void {
    const repository = app.configRepository
    const settings = resolveSettings(
      repository.has(CONFIG_KEY) ? repository.get(CONFIG_KEY) : undefined,
    )
    this.#settings = settings
    if (!settings.enabled) return
    // Resolved on first request: the logger and the rate-limit store are bound by then.
    let handlers: ReturnType<typeof createHandlers> | undefined
    const ready = (): ReturnType<typeof createHandlers> => {
      handlers ??= createHandlers({
        settings,
        service: () => app.make(CommentsToken),
        limiter: createLimiter(() => app.make(RateLimitStoreToken), settings.rateLimits),
        logger: app.make(LoggerToken).child({ module: 'comments' }),
      })
      return handlers
    }
    const thread = '/{subjectType}/{subjectId}'
    const one = `${thread}/{commentId}`
    app.addRoutes(
      (router) => {
        router.get(thread, (ctx) => ready().thread(ctx)).name('comments.index')
        router.post(thread, (ctx) => ready().post(ctx)).name('comments.store')
        router.patch(one, (ctx) => ready().edit(ctx)).name('comments.update')
        router.delete(one, (ctx) => ready().remove(ctx)).name('comments.destroy')
        router.put(`${one}/reaction`, (ctx) => ready().react(ctx)).name('comments.react')
        router.delete(`${one}/reaction`, (ctx) => ready().unreact(ctx)).name('comments.unreact')
      },
      { prefix: settings.path, group: 'api' },
    )
  }

  override boot(app: Application): void {
    const settings = this.#settings ?? resolveSettings(undefined)
    if (!settings.enabled) return
    const container = app.container
    const logger = container.make(LoggerToken).child({ module: 'comments' })
    if (Object.keys(settings.subjects).length === 0)
      logger.warn('comments: no table takes comments', {
        hint: 'List tables under subjects in config/comments.ts, for example subjects: { invoices: {} }.',
      })
    const resolver = container.has(SubjectResolverToken)
      ? container.make(SubjectResolverToken)
      : undefined
    const loaders = new Map<string, (id: string) => Promise<object | undefined>>()
    for (const [table, subject] of Object.entries(settings.subjects)) {
      const load = loaderFor(table, resolver, subject.plainRows)
      // Fail closed: a policy must see the record the app's own model would load (subjects.ts).
      if (load === undefined)
        throw configError(
          `subjects.${table} can't be loaded the app's way: bind SubjectResolverToken with modelResolver({ ${table}: ${subject.model} }) in a provider's register(), or set subjects.${table}.plainRows: true if ${subject.model} has no global scopes or accessors its policy relies on`,
        )
      loaders.set(table, load)
    }
    if (!container.has(MentionResolverToken)) {
      const users = settings.mentions.enabled
        ? loaderFor(settings.mentions.table, resolver, settings.mentions.plainRows)
        : undefined
      if (settings.mentions.enabled && users === undefined)
        logger.warn('comments: mentions resolve nobody until users can be loaded', {
          hint: `Add ${settings.mentions.table} to the SubjectResolverToken resolver (modelResolver({ ${settings.mentions.table}: ${settings.mentions.model} })), or set mentions.plainRows: true.`,
        })
      container.value(
        MentionResolverToken,
        users === undefined
          ? noMentions
          : policyMentionResolver(settings.mentions, () => app.make(PolicyRegistryToken), users),
      )
    }
    const clock = container.make(ClockToken)
    const tenant = (): string | undefined => currentTenant()
    const service = new CommentsService({
      settings,
      store: new CommentStore({ tenant }),
      policies: () => app.make(PolicyRegistryToken),
      loaders: (table) => loaders.get(table),
      resolver: () => app.make(MentionResolverToken),
      dispatcher: createMentionDispatcher({
        settings: settings.notifications,
        bus: () => app.make(EventBusToken) as unknown as MentionBus,
        notifications: () =>
          container.has(NotificationManagerToken) ? app.make(NotificationManagerToken) : undefined,
        userType: () =>
          container.has(NotificationsConfigToken)
            ? app.make(NotificationsConfigToken).bell.userType
            : 'users',
        logger,
      }),
      now: () => clock.now(),
      tenant,
      logger,
    })
    container.value(CommentsToken, service)
  }
}

export default CommentsServiceProvider
