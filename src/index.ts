/**
 * `@strutvane/comments`: threaded comments, @mentions and reactions on any record of a Strutvane
 * app. Most apps only need the provider (`@strutvane/comments/provider`, listed by the installer),
 * the tables that take comments in `config/comments.ts`, and a `comment` method in those models'
 * policies.
 *
 * A UI renders bodies with {@link parseCommentBody} (tokens, never HTML):
 *
 * ```ts
 * import { parseCommentBody } from '@strutvane/comments'
 * const blocks = parseCommentBody(comment.body, { format: comment.format, mentions: comment.mentions })
 * ```
 *
 * The other exports are the building blocks, for custom setups and tests: settings, name rules,
 * body checks, the store, the service, the mention resolver and dispatcher, the limiter, the
 * problem catalog and the handlers.
 *
 * @module
 */
export { type BodyCheck, type BodyIssue, type BodyLimits, checkBody, mentionedIds } from './body.ts'
export {
  COMMENTS_PROBLEM_CODES,
  CommentsProblem,
  type CommentsProblemCode,
  configError,
  isCommentsProblem,
  isTenantRequired,
  PROBLEM_STATUS,
  PROBLEM_TITLES,
} from './errors.ts'
export {
  type CommentHandlers,
  createHandlers,
  type HandlerOptions,
  parsePage,
} from './http/handlers.ts'
export { issue, readJsonObject, unknownMembers } from './http/request.ts'
export { inertJson, json, problemResponse } from './http/respond.ts'
export {
  type CommentLimiter,
  createLimiter,
  type LimitKind,
  type LimitResult,
} from './limiter.ts'
export {
  type BlockToken,
  type InlineToken,
  MAX_HREF,
  type ParseOptions,
  parseCommentBody,
  SPAN_WINDOW,
  safeHref,
} from './markdown.ts'
export {
  type MentionContext,
  type MentionResolver,
  MentionResolverToken,
  noMentions,
  policyMentionResolver,
} from './mentions.ts'
export { COMMENTS_MESSAGES_EN, formatMessage, type MessageCatalog } from './messages.ts'
export {
  ACTOR_TYPE,
  COMMENT_ID,
  isReaction,
  KEY_TEXT,
  keyText,
  keyValue,
  MODEL_NAME,
  modelNameFor,
  REACTIONS,
  REFUSED_NAMES,
  type Reaction,
  TABLE_NAME,
} from './names.ts'
export {
  createMentionDispatcher,
  MENTION_NOTIFICATION_TYPE,
  MENTION_RATE_LIMIT,
  MENTIONED_EVENT,
  type MentionBus,
  type MentionData,
  type MentionDispatcher,
  type MentionDispatcherOptions,
  type MentionedPayload,
  mentionNotification,
} from './notify.ts'
export { type ModerationContext, may } from './policy.ts'
export {
  actorOf,
  CommentsService,
  type CommentsServiceOptions,
  type CommentView,
  type PostInput,
  type ThreadView,
  view,
} from './service.ts'
export {
  CONFIG_KEY,
  type CommentFormat,
  type CommentsSettings,
  DEFAULT_PATH,
  FORMATS,
  type MentionSettings,
  type NotificationSettings,
  OWN_TABLES,
  type RateLimitSettings,
  resolveSettings,
  type SubjectSettings,
} from './settings.ts'
export {
  type ActorRef,
  COMMENTS_TABLE,
  type CommentPage,
  CommentStore,
  type CommentStoreOptions,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  MAX_NOTIFIED,
  type NewComment,
  REACTIONS_TABLE,
  type ReactionSummary,
  type StoredComment,
  type SubjectRef,
} from './store.ts'
export {
  type FindableModel,
  loaderFor,
  modelResolver,
  type SubjectResolver,
  SubjectResolverToken,
} from './subjects.ts'
export { CommentsToken } from './tokens.ts'
