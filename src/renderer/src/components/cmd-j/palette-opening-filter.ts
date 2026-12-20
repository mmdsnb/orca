import type { AppState } from '@/store/types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { EMPTY_PALETTE_FILTER, type PaletteFilterSelection } from './palette-filter'

// Personal fork: open Ctrl+K / Jump Palette unfiltered across all hosts and projects.
export function worktreeJumpPaletteOpeningFilter(
  _state: AppState,
  _sharedBotPending: boolean,
  _groups: readonly BotGroup[]
): PaletteFilterSelection {
  return EMPTY_PALETTE_FILTER
}

export function readWorktreeJumpPaletteOpeningFilter(): PaletteFilterSelection {
  return EMPTY_PALETTE_FILTER
}
