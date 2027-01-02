/**
 * @prisms/ui — shared React hooks (PowerSync reactive queries → core
 * selectors), the PowerSync data layer (schema, connector, command bridge),
 * and the base design system. Imports core; never imports server.
 */
export const UI_PACKAGE = '@prisms/ui' as const;

// data layer
export { appSchema, clientSchema, client_commands, overlay_effects, deleted_snapshots, sync_review_items, CLIENT_TABLE_NAMES, LOCAL_ONLY_TABLE_NAMES } from './powersync/schema';
export {
  CONFIRM_SETTLE_MS,
  createConnector,
  startCommandUpload,
  type ConnectorOptions,
  type CommandRejection,
  type CommandUploadOptions,
  type WatchableDb,
} from './powersync/connector';
export { createCommands, type PrismsCommands, type CommandContext } from './powersync/commands';
export {
  newId,
  createHlc,
  getDeviceId,
  browserClock,
  browserRng,
  observeImportedHlc,
  persistImportedHlc,
  loadImportedHlcFloor,
  __resetHlcFloorForTests,
} from './powersync/client-runtime';

// portability + privacy adapters (1.3 §13.1/§13.2, R13/R20) — M13
export {
  type SecureStorage,
  createWebSecureStorage,
  createMemorySecureStorage,
} from './adapters/secure-storage';
export { type DbEncryptionAdapter, noopDbEncryption, createStaticDbEncryption } from './adapters/db-encryption';
export {
  encryptExport,
  decryptExport,
  isEncryptedExport,
  ENCRYPTED_EXPORT_FORMAT,
  ENCRYPTED_EXPORT_VERSION,
  type EncryptedExport,
} from './portability/crypto';
export {
  serializeExport,
  parseImportFile,
  exportFilename,
  ImportFormatError,
  type SerializeOptions,
  type ParseOptions,
} from './portability/export-import';
export {
  buildJournalArchive,
  journalDayFilename,
  journalArchiveFilename,
  periodNoteFilename,
  type JournalExportEntry,
  type PeriodNoteExportEntry,
} from './portability/journal-md';
export {
  applyMarkdownEdit,
  truncatePlain,
  type Selection,
  type MarkdownAction,
  type MarkdownEdit,
} from './markdown';
export {
  projectTone,
  journalTitleOf,
  isJournalContentEmpty,
  visionColorOf,
  visionHex,
  firstFreeVisionColor,
  readVisionHorizon,
  formatHorizon,
  isHorizonAmount,
  VISION_COLORS,
  VISION_PALETTE,
  PERSONAL_VISION_HEX,
  HORIZON_UNITS,
  HORIZON_PRESETS,
  HORIZON_MIN,
  HORIZON_MAX,
  type DotTone,
  type VisionColor,
  type HorizonUnit,
  type VisionHorizon,
} from './format';
export {
  EMPTY_TASK_DEFAULTS,
  TASK_DEFAULT_LIMITS,
  readTaskDefaults,
  hasTaskDefaults,
  withTaskDefaults,
  applyTaskDefaults,
  DURATION_UNITS,
  DURATION_MAX,
  isDurationAmount,
  readDurationEstimate,
  withDurationEstimate,
  formatDuration,
  durationEndDate,
  readBudgetStrict,
  withBudgetStrict,
  type TaskDefaults,
  type DefaultedTaskFields,
  type DurationUnit,
  type DurationEstimate,
} from './project-defaults';

export { readTaskTemplate, taskTemplatesOf, type TaskTemplate } from './task-templates';

// two-layer client store (1.3 §7.2, R15) — M0 spike
export {
  createSqlOverlayStore,
  readMergedRows,
  type OverlayStore,
  type OverlayStoreOptions,
  type PendingCommand,
  type SqlExecutor,
  type SqlTx,
  type ReviewItem,
  type AckEffect,
} from './powersync/overlay-store';
export { createExecuteCommand, type ExecuteCommand, type ExecuteContext, type ExecuteDeps, type ExecuteOptions } from './powersync/execute';
export { buildOptimisticEffects, buildAcceptSuggestionEffects, type EffectSpec, type OptimisticEffectCtx, type AcceptSuggestionBlock } from './powersync/effects';
export { uploadClientCommands, UploadClientError, MAX_UPLOAD_BATCH, type UploadCommandsOptions, type UploadSummary } from './powersync/upload-commands';

// persistent client read layer (1.4 §7.14, Fix A) — M11
export { PrismsDataLater, PrismsDataProvider, useCoreData, usePrismsData, useSharedReady, toOverlayEffect, type CoreData, type OverlayRead, type PrismsData, type SharedRows } from './powersync/data-provider';
export { WarmQueryPool, rowsEqual, isWarmPoolDb, type WarmPoolDb, type WarmWatchState } from './powersync/warm-query-pool';
export { createReadinessGate, ReadinessProvider, useReadinessGate, useHoldReady, useGatePending, type ReadinessGate } from './readiness';
export { tablesFromSql, watchTablesFromSql, type ResolvesTables } from './powersync/watched-tables';
export { readWholeTables, type ReadsRows } from './powersync/table-reads';

// sync-stream tiers — lazy Tier 2 (1.3 §7.3) — M14; lazy journal months (D3) — J3
export {
  subscribeHistory,
  HISTORY_STREAM,
  createJournalMonthSubscriptions,
  JOURNAL_MONTH_STREAM,
  type StreamSubscriber,
  type StreamSubscription,
  type HistorySubscribeOptions,
  type JournalMonthSubscriptions,
  type JournalMonthOptions,
} from './powersync/streams';

// provenance ("why does this exist?", §7.8) — M9
export { explainProvenance, type ProvenanceFields, type ProvenanceExplanation } from './provenance';

// hooks
export {
  useNodeTree,
  useFullNodeTree,
  useArchivedNodeIds,
  useDependencyEdges,
  useFactContext,
  useWorklist,
  useRunningTimer,
  useRunningTimers,
  useActivityInbox,
  usePromoteTargets,
  useDayTimeLeft,
  useNextBlockMinutes,
  useAgenda,
  useHabits,
  useHabitAutoComplete,
  useRoadmapExpiry,
  useHabitHistory,
  useKanban,
  useDecisionBoards,
  useDashboard,
  useFlowchart,
  useGantt,
  useRules,
  useBlockers,
  useUserSettings,
  useAggregates,
  useCommands,
  useSyncQueue,
  useReviewInbox,
  useLongSessions,
  useRecentSessions,
  CLOCK_LOG_DAYS,
  useTagCatalog,
  useBlockTags,
  useJournalMonths,
  useJournalDay,
  usePeriodNotes,
  usePeriodNote,
  useAgendaPlans,
  useBreaks,
  useTimezoneChanges,
  useDayLog,
  useDayLogsByDate,
  useTimeBlocksForDay,
  useTaskSteps,
  useTaskStepsByTask,
  useTaskProgress,
  useTaskTimeEntries,
  type TaskTimeEntry,
  useTimelineSessions,
  type TimelineSession,
  useProjectLoggedMinutes,
  useTaskLoggedMinutes,
  useTasksByProject,
  useGroupedWorklist,
  useMyDayAvailable,
  useProjectPriorities,
  useProjectRanking,
  useDoneToday,
  useCompletedTasks,
  useRecentlyDeleted,
  useTodayItinerary,
  useBlockedTasks,
  useHabitTasks,
  // loading-aware read layer (1.4 §7.15, Fix C) — M12
  useIsHydrated,
  DEFAULT_DRAG_MINUTES,
  useHabitsHydrated,
  useDecisionsHydrated,
  useRulesHydrated,
  useReviewInboxHydrated,
  __resetReadCacheForTests,
  clearReadCaches,
  type RowsRead,
  type WorklistItem,
  type MyDayItem,
  type DoneTodayItem,
  type ProjectTasksGroup,
  type BlockedTask,
  type RunningTimer,
  type RunningTimers,
  type PromoteTarget,
  type Agenda,
  type AgendaBlock,
  type FocusTask,
  type AgendaEntry,
  type TodoTask,
  type AgendaTask,
  type HabitView,
  type KanbanColumn,
  type DecisionBoardView,
  type RankedProject,
  type DashboardData,
  type ProjectCompletion,
  type FlowNode,
  type FlowEdge,
  type FlowchartView,
  type GanttBar,
  type GanttView,
  type AggregateRow,
  type UserSettingsView,
  type BlockTagView,
  type TimeBlockOption,
  type HabitTasksView,
  type ReviewItemView,
  type LongSessionView,
  type LoggedSession,
  type JournalMonthsRead,
  type JournalDayRead,
  type PeriodNotesRead,
  type SyncQueueState,
  type TodayItinerary,
  useLoggedTimeByDay,
} from './hooks';
export {
  RECENTLY_DELETED_DAYS,
  buildSnapshot,
  createSqlDeletedSnapshots,
  listRecentlyDeleted,
  restoreEffects,
  toDeletedSnapshot,
  type DeletedSnapshot,
  type DeletedSnapshotStore,
  type DeletedTaskItem,
} from './powersync/deleted-snapshots';
export { groupWorklistBySchedule, type WorklistGroup } from './worklist-grouping';
export {
  blocksForDay,
  buildItinerary,
  loggedMinutesByTask,
  minutesOfDay,
  formatWallTime,
  type DayBucketOptions,
  type ItineraryRow,
  type ItineraryState,
} from './today-itinerary';
export {
  buildDayMap,
  type DayMap,
  type DayMapSegment,
  type DayMapState,
  type DayMapZone,
} from './day-map';

// design system
export { PageActionsSlot, PageHeadSlot } from './components/PageHead';
export { fitTab, placeTab, type TabFit, type TabParts, type TabPlace, type TabSize } from './components/topbar-tab';
export { EDGE_DELAY_MS, Layout, PEEK_DELAY_MS, RAIL_EDGE_X, type LayoutProps, type NavItemSpec, type NavGroupSpec, type BreadcrumbSpec } from './components/Layout';
export { Ic, IconSprite, type IcProps, type IconName } from './components/icons';
export { List, ListItem, Skeleton, ListSkeleton, type ListProps, type ListItemProps, type SkeletonProps } from './components/List';
export { Modal, type ModalProps } from './components/Modal';
export {
  ThresholdMark,
  ThresholdLockup,
  DepthPrism,
  LAYER_PRISMS,
  LOCKUP,
  markStroke,
  type ThresholdMarkProps,
  type ThresholdLockupProps,
  type LockupLayout,
  type DepthPrismProps,
  type MarkTone,
  type MarkVariant,
} from './components/Mark';
