import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  readSessionModels,
  type AcpModelCatalogSessionConnection
} from '../acp/discovery/acp-listing-session-models'
import type { AcpSessionModelDiscovery } from '../acp/discovery/acp-model-discovery-policy'
import type {
  InitializeResponse,
  SessionConfigOption
} from '../acp/generated/acp-protocol.generated'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { REGISTERED_STRUCTURED_AGENTS } from '../agent-launch/agent-launch-support-place'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import {
  agentChatPermissionModes,
  isNativeChatAgent
} from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import {
  fillsLiveModelsFromCatalog,
  usesModelSpecificAcpEfforts
} from '../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { ACPW_ACP_DIALECT, ACPW_LAUNCH_SPEC } from './acpw-acp-launch-spec'

const ACPW_LISTING: AcpSessionModelDiscovery = {
  kind: 'session',
  listingNamesConfiguredModel: false
}

const DELETABLE_INITIALIZE: InitializeResponse = {
  protocolVersion: 1,
  agentCapabilities: { sessionCapabilities: { delete: {} } }
}

const ACPW_MODELS = [
  'agy/gemini-4-neon',
  'qoder/dfmodel',
  'agy/gemini-pro-orchestrator-neon'
] as const

const ACPW_EFFORTS: Readonly<Record<string, readonly string[]>> = {
  'agy/gemini-4-neon': ['low', 'medium', 'high', 'xhigh'],
  'qoder/dfmodel': ['high', 'max', 'low', 'none']
}

function acpwConfigOptions(model: string): SessionConfigOption[] {
  const modelOption: SessionConfigOption = {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: model,
    options: ACPW_MODELS.map((value) => ({ value, name: value }))
  }
  const efforts = ACPW_EFFORTS[model]
  if (!efforts) {
    return [modelOption]
  }
  return [
    modelOption,
    {
      id: 'thought_level',
      name: 'Thought level',
      category: 'thought_level',
      type: 'select',
      currentValue: 'high',
      options: efforts.map((value) => ({ value, name: value }))
    }
  ]
}

function createAcpwListingConnection(initialModel = 'agy/gemini-4-neon') {
  const setConfigOption = vi.fn(async (configId: string, value: string) => {
    expect(configId).toBe('model')
    return { configOptions: acpwConfigOptions(value) }
  })
  const connection: AcpModelCatalogSessionConnection = {
    initialize: async () => DELETABLE_INITIALIZE,
    start: async () => ({
      kind: 'new' as const,
      sessionId: 'acpw-list-1',
      response: { sessionId: 'acpw-list-1', configOptions: acpwConfigOptions(initialModel) }
    }),
    setConfigOption,
    deleteSession: async () => ({}),
    close: async () => undefined
  }
  return { connection, setConfigOption }
}

const LAUNCH_ARGS_INPUT = { fullAccess: false, pluginDirs: [] } as const

describe('ACPW_LAUNCH_SPEC', () => {
  it('registers acpw as a structured ACP chat agent', () => {
    expect(acpLaunchSpecFor('acpw')).toBe(ACPW_LAUNCH_SPEC)
    expect(REGISTERED_STRUCTURED_AGENTS).toContain('acpw')
    expect(structuredAgentRuntimeMetadata('acpw')?.definition.agent).toBe('acpw')
    expect(isNativeChatAgent('acpw')).toBe(true)
    expect(agentChatPermissionModes('acpw')?.modes).toEqual(['ask', 'full-access'])
  })

  it('runs `acpw acp` and passes Orca instructions through --append-system-prompt-file', async () => {
    expect(ACPW_LAUNCH_SPEC.command).toBe('acpw')
    expect(ACPW_LAUNCH_SPEC.args(LAUNCH_ARGS_INPUT)).toEqual(['acp'])
    expect(ACPW_LAUNCH_SPEC.instructions?.eachStart).toBe(true)
    const delivery = await ACPW_LAUNCH_SPEC.instructions?.launch({
      text: 'orchestration notes',
      file: async () => '/tmp/acpw-instructions.md',
      folder: async () => '/tmp',
      emptyFolder: async () => '/tmp',
      env: {},
      cwd: '/work',
      version: '0.0.21'
    })
    expect(delivery).toEqual({ args: ['--append-system-prompt-file', '/tmp/acpw-instructions.md'] })
  })

  it('maps Ask to `default` and Full access to `yolo` from 0.0.21', () => {
    expect(ACPW_LAUNCH_SPEC.permissionModeConfig).toEqual({
      minimumVersion: '0.0.21',
      values: { ask: 'default', 'full-access': 'yolo' }
    })
  })

  it('reads its data directory from ACPW_HOME and finds uv/pipx installs', async () => {
    expect(ACPW_LAUNCH_SPEC.account.pin).toEqual({ accountHomeVariable: 'ACPW_HOME' })
    await expect(
      ACPW_LAUNCH_SPEC.account.resolve({
        launchEnv: { ACPW_HOME: '/custom/acpw' },
        stateDirectory: '/state'
      })
    ).resolves.toEqual({ variable: 'ACPW_HOME', path: '/custom/acpw' })
    expect(ACPW_LAUNCH_SPEC.installDirectories({ env: {}, homePath: '/home/u' })).toEqual([
      join('/home/u', '.local', 'bin')
    ])
  })

  it('discovers models through a session and resumes through ACP session/load', () => {
    expect(ACPW_LAUNCH_SPEC.modelDiscovery).toEqual({
      kind: 'session',
      listingNamesConfiguredModel: false
    })
    expect(ACPW_LAUNCH_SPEC.sessionHistory?.resumeAgents).toEqual(['acpw'])
    expect(ACPW_LAUNCH_SPEC.transcriptImport).toBeNull()
  })

  it('probes per-model thinking efforts on demand', async () => {
    expect(ACPW_LAUNCH_SPEC.dialect).toBe(ACPW_ACP_DIALECT)
    expect(ACPW_ACP_DIALECT.probesModelEfforts).toBe('on-demand')
    expect(usesModelSpecificAcpEfforts('acpw')).toBe(true)
    expect(fillsLiveModelsFromCatalog('acpw')).toBe(true)

    const initial = createAcpwListingConnection()
    const listed = await readSessionModels(
      ACPW_LAUNCH_SPEC,
      ACPW_LISTING,
      initial.connection,
      '/repo'
    )
    expect(initial.setConfigOption).not.toHaveBeenCalled()
    expect(listed.attemptedModels).toEqual([])
    expect(
      listed.models
        .find((model) => model.id === 'agy/gemini-4-neon')
        ?.efforts.map((choice) => choice.value)
    ).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(listed.models.find((model) => model.id === 'qoder/dfmodel')?.effortsKnown).toBe(false)
    expect(
      listed.models.find((model) => model.id === 'agy/gemini-pro-orchestrator-neon')?.effortsKnown
    ).toBe(false)

    const probeQoder = createAcpwListingConnection()
    const probedQoder = await readSessionModels(
      ACPW_LAUNCH_SPEC,
      ACPW_LISTING,
      probeQoder.connection,
      '/repo',
      undefined,
      ['qoder/dfmodel']
    )
    expect(probeQoder.setConfigOption).toHaveBeenCalledTimes(1)
    expect(probeQoder.setConfigOption).toHaveBeenCalledWith('model', 'qoder/dfmodel')
    expect(probedQoder.attemptedModels).toEqual(['qoder/dfmodel'])
    const qoder = probedQoder.models.find((model) => model.id === 'qoder/dfmodel')
    expect(qoder?.efforts.map((choice) => choice.value)).toEqual(['high', 'max', 'low', 'none'])
    expect(qoder?.effortsKnown).toBeUndefined()

    const probeNoEffort = createAcpwListingConnection()
    const probedNoEffort = await readSessionModels(
      ACPW_LAUNCH_SPEC,
      ACPW_LISTING,
      probeNoEffort.connection,
      '/repo',
      undefined,
      ['agy/gemini-pro-orchestrator-neon']
    )
    expect(probeNoEffort.setConfigOption).toHaveBeenCalledTimes(1)
    expect(probeNoEffort.setConfigOption).toHaveBeenCalledWith(
      'model',
      'agy/gemini-pro-orchestrator-neon'
    )
    const noEffort = probedNoEffort.models.find(
      (model) => model.id === 'agy/gemini-pro-orchestrator-neon'
    )
    expect(noEffort?.efforts).toEqual([])
    expect(noEffort?.effortsKnown).toBeUndefined()
  })
})
