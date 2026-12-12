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
 *   `NotificationsConfigToken`; provides `CommentsToken` and, unless the app bound its own,
 *   `MentionResolverToken`.
 * - **Domain events:** emits `comments.mentioned`.
 *
 * Failure scenarios:
 * - **Invalid `config/comments.ts`:** the boot fails naming the setting (a typo in a security
 *   setting must not quietly fall back to something else).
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
import { createHandlers } from './http/handlers.ts'
import { createLimiter } from './limiter.ts'
import { MentionResolverToken, policyMentionResolver } from './mentions.ts'
import { createMentionDispatcher, type MentionBus } from './notify.ts'
import { CommentsService } from './service.ts'
import { CONFIG_KEY, type CommentsSettings, resolveSettings } from './settings.ts'
import { CommentStore } from './store.ts'
import { CommentsToken } from './tokens.ts'

export { MentionResolverToken } from './mentions.ts'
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
    if (!container.has(MentionResolverToken))
      container.value(
        MentionResolverToken,
        policyMentionResolver(settings.mentions, () => app.make(PolicyRegistryToken)),
      )
    const clock = container.make(ClockToken)
    const tenant = (): string | undefined => currentTenant()
    const service = new CommentsService({
      settings,
      store: new CommentStore({ tenantColumn: tenantColumnOf(app), tenant }),
      policies: () => app.make(PolicyRegistryToken),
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

/**
 * The app's tenant column when tenancy is on (`config/tenancy.ts`). The ORM's own
 * `tenantColumn()` is internal on 0.4.2 (RFC §10 gap 7).
 */
function tenantColumnOf(app: Application): string | undefined {
  const repository = app.configRepository
  const tenancy: unknown = repository.has('tenancy') ? repository.get('tenancy') : undefined
  if (typeof tenancy !== 'object' || tenancy === null) return undefined
  const { enabled, column } = tenancy as { readonly enabled?: unknown; readonly column?: unknown }
  if (enabled !== true) return undefined
  return typeof column === 'string' && column !== '' ? column : 'tenant_id'
}
