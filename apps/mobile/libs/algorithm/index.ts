// The local pipeline's storage layer: `xrend.algorithm.db` and the profile
// namespace that partitions it.
//
// App code imports from here. Tests import the individual modules, because this
// barrel reaches `database.ts` and therefore `expo-sqlite`, which does not load
// outside Metro — that separation is the whole point of `AlgorithmDatabase`.

export { ALGORITHM_DATABASE_NAME, openAlgorithmDatabase } from "./database";

export {
  ACCOUNT_PROFILE_PREFIX,
  GUEST_PROFILE_PREFIX,
  accountProfileKey,
  clearProfile,
  clearProfileCache,
  clearProfileViewports,
  ensureInstallId,
  guestProfileKey,
  isGuestProfileKey,
  localProfileKey,
  type ProfileKeyStore,
} from "./profile";

export {
  ALGORITHM_CACHE_TABLES,
  ALGORITHM_TABLES,
  applySchema,
} from "./schema";

export {
  commitSync,
  countFreshCandidates,
  countLaneInventory,
  deliveryReasonKey,
  markDismissed,
  markShown,
  mergeCandidates,
  readCandidates,
  readRecentPosts,
  searchReservoir,
  readCursors,
  readRecentPostIds,
  removeAuthors,
  removePosts,
  resetReservoir,
  updateCandidatePost,
  writeCursors,
  type ReadCandidatesOptions,
} from "./reservoir";

export {
  moveInfoSubscriptions,
  pruneInfoSubscriptions,
  readInfoSubscriptions,
  setInfoSubscription,
  type SetInfoSubscriptionResult,
} from "./info-subscriptions";

export {
  countUnreadInbox,
  insertInboxItems,
  markAllInboxRead,
  markInboxRead,
  readInboxItem,
  readInboxItems,
  removeInboxItem,
  type InboxItem,
  type InboxMatch,
  type NewInboxItem,
} from "./inbox";

export {
  readDeclinedSuggestionHashes,
  recordDeclinedSuggestions,
  suggestionTargetHash,
} from "./declined-suggestions";

export {
  CANDIDATE_MAX_AGE_MS,
  CANDIDATE_MAX_ROWS,
  CANDIDATE_WINDOW_MS,
  DECLINED_SUGGESTION_MAX_AGE_MS,
  EMBEDDING_MAX_ROWS,
  HISTORY_MAX_AGE_MS,
  INBOX_MAX_AGE_MS,
  INBOX_MAX_ITEMS,
  sweep,
  wipeEmbeddingsForModelChange,
  type SweepOptions,
  type SweepResult,
} from "./retention";

export { CURSOR_STREAMS } from "./types";
export type {
  AlgorithmDatabase,
  CupHistoryState,
  CursorAdvance,
  CursorStream,
  LaneCursorState,
  ReservoirCursors,
  ReservoirEntry,
  SqlBindValue,
  SqlRunResult,
  SyncCommit,
} from "./types";
