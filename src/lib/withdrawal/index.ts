// The public API of the withdrawal (module map, section 2.6): one slot per file that the
// plan gives the module, with the operations it will export. A task adds its exports in
// its own file's slot only (section 9).

// preview.ts: previewWithdrawal, previewPlayerDeletion
export { previewPlayerDeletion, previewWithdrawal } from './preview';
export type {
  HeldCase,
  PlayerDeletionPreview,
  PreviewEntry,
  PreviewLine,
  PreviewTarget,
  WithdrawalPreview,
} from './preview';

// withdraw.ts: withdrawEvent, deleteSentMessagesAbout, eraseEventWithScope, with
// erase-scope.ts beside it for the erasure step and its variants
export { deleteSentMessagesAbout, eraseEventWithScope, withdrawEvent } from './withdraw';
export type {
  CommittedTelegramStep,
  DeletionOutcome,
  MessageLeft,
  SentMessage,
  SentMessagesDeleted,
  TelegramDeletion,
  TelegramDeletionStep,
} from './withdraw';
export type { EventEraser, ScopeRefusal, ScopeVariant, UnreadSentMessage } from './erase-scope';

// player-data.ts: deletePlayerData, with erase-player.ts beside it for the erasure's steps
export { deletePlayerData } from './player-data';
export type { CommittedPlayerTelegramStep, PlayerTelegramDeletion } from './player-data';
export type { PlayerEraser } from './erase-player';

// reapply.ts: reapplyLedger
export { reapplyLedger } from './reapply';
