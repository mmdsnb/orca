import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { REGISTERED_STRUCTURED_AGENTS } from '../agent-launch/agent-launch-support-place'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import {
  agentChatPermissionModes,
  isNativeChatAgent
} from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import { ACPW_LAUNCH_SPEC } from './acpw-acp-launch-spec'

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
})
