import { describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { RuntimeClientSettingsController } from './runtime-client-settings'

// Keep settings.update tests off the real ~/.claude directory on CI runners with claude on PATH.
vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn().mockResolvedValue(undefined) })
}))

type StoredSettings = ReturnType<RuntimeStore['getSettings']>

function settingsGet(settings: StoredSettings) {
  return new RuntimeClientSettingsController({ getSettings: () => settings }).get()
}

describe('settings.get botsEnabled', () => {
  const defaults = getDefaultSettings('/home/user')

  it('reports the host bots switch to paired clients as stored', () => {
    expect(settingsGet({ ...defaults, botsEnabled: false }).botsEnabled).toBe(false)
    expect(settingsGet({ ...defaults, botsEnabled: true }).botsEnabled).toBe(true)
  })

  it('reports on when the stored setting is missing', () => {
    const { botsEnabled: _omitted, ...stored } = defaults
    expect(settingsGet(stored).botsEnabled).toBe(true)
  })

  it('reports the stored switch back in settings.update replies', async () => {
    let stored: GlobalSettings = { ...defaults, botsEnabled: true }
    const controller = new RuntimeClientSettingsController({
      getSettings: () => stored,
      updateSettings: (updates: Partial<GlobalSettings>) => {
        stored = { ...stored, ...updates }
        return stored
      },
      runDurableMutation: vi.fn()
    })
    const reply = await controller.update({ botsEnabled: false })
    expect(reply.botsEnabled).toBe(false)
  })
})
