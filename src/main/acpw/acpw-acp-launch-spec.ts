import { join } from 'node:path'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import { deliverAppendSystemPromptFileInstructions } from '../acp/launch/acp-instructions'
import { directoryAccountBinding } from '../acp/launch/acp-account-binding'
import type { StructuredAgentSessionHistory } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

// ACPW keeps virtual sessions (`acpw-<n>`) in its own SQLite store and re-serves them through
// ACP `session/load`, so a chat resumes through the ACP session, not a CLI transcript store.
const ACPW_SESSION_HISTORY: StructuredAgentSessionHistory = {
  rowAgents: [],
  resumeAgents: ['acpw'],
  rowSessionId: (link) => link.handle.nativeId,
  parseResumeArgs: () => null
}

export const ACPW_LAUNCH_SPEC: AcpLaunchSpec = {
  agent: 'acpw',
  command: 'acpw',
  args: () => ['acp'],
  env: {},
  dialect: GENERIC_ACP_DIALECT,
  loginCommand: [],
  // `acpw` reads its data directory from ACPW_HOME (`$XDG_DATA_HOME/acpw` by default).
  account: directoryAccountBinding('ACPW_HOME', (homePath) =>
    join(homePath, '.local', 'share', 'acpw')
  ),
  // `uv tool install acpw` and pipx both land here.
  installDirectories: ({ homePath }) => [join(homePath, '.local', 'bin')],
  // ACPW publishes every backend's models as a session `model` config option, so a throwaway
  // session lists them; a live chat re-reads them after a backend switch.
  modelDiscovery: { kind: 'session', listingNamesConfiguredModel: false },
  // ACPW merges this file ahead of the client's own system prompt on every launch.
  instructions: deliverAppendSystemPromptFileInstructions,
  // ACPW exposes stable `default` / `yolo` values for its mode config option regardless of the
  // backend behind it: Ask writes `default`, Full access writes `yolo`.
  permissionModeConfig: {
    minimumVersion: '0.0.21',
    values: { ask: 'default', 'full-access': 'yolo' }
  },
  transcriptImport: null,
  sessionHistory: ACPW_SESSION_HISTORY
}
