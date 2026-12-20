import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { paletteFilterForResolvedSelection, resolvePaletteFilterSelection } from './palette-filter'
import {
  readWorktreeJumpPaletteOpeningFilter,
  worktreeJumpPaletteOpeningFilter
} from './palette-opening-filter'

it('opens unfiltered across hosts and repositories regardless of active workspace or sidebar scope', () => {
  const workspaceId = 'repo::/project'
  const sidebar = { hostIds: ['local', 'runtime:other'], repoIds: ['project'] }
  const empty = { hostIds: [], repoIds: [] }
  const hosts: { id: ExecutionHostId }[] = [
    { id: 'local' },
    { id: 'runtime:other' },
    { id: 'runtime:remote' }
  ]
  const state: AppState = {
    ...useAppStore.getInitialState(),
    activeView: 'terminal',
    activeWorkspaceKey: worktreeWorkspaceKey(workspaceId),
    activeWorktreeId: workspaceId,
    activeWorkspaceExecutionHostId: 'runtime:remote',
    visibleWorkspaceHostIds: ['local', 'runtime:other'],
    filterRepoIds: ['project']
  }
  const filter = (overrides: Partial<AppState> = {}, sharedBotPending = false) =>
    paletteFilterForResolvedSelection(
      resolvePaletteFilterSelection(
        worktreeJumpPaletteOpeningFilter({ ...state, ...overrides }, sharedBotPending, []),
        hosts,
        hosts
      )
    )

  expect(filter()).toEqual(empty)
  expect(filter({ activeView: 'tasks' })).toEqual(empty)
  expect(filter({ activeWorkspaceKey: null, activeWorktreeId: null })).toEqual(empty)
  expect(filter({ activeView: 'skills' })).toEqual(empty)
  expect(filter({}, true)).toEqual(empty)
  expect(readWorktreeJumpPaletteOpeningFilter()).toEqual(empty)
  expect(resolvePaletteFilterSelection(sidebar, hosts, hosts.slice(0, 1))).toBe(sidebar)
})
