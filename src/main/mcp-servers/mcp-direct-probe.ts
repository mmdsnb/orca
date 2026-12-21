// Fallback MCP protocol probe used when a host check has no supporting agent CLI (e.g. hosts
// without Claude Code or servers disabled for Claude). Sends a bounded JSON-RPC `initialize`
// directly over HTTP/SSE or stdio and redacts saved header/env secrets from any reported detail.
import { spawn } from 'node:child_process'
import { z } from 'zod'
import type { BotToolProblem, BotToolServer } from '../../shared/bot-tools'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { readBotToolCredentialsReader } from '../bots/bot-tool-credentials-async'
import { botToolEntries, readBotToolsSnapshot } from '../bots/bot-tools-file'
import { redactBotToolProblems } from '../bots/bot-tool-redaction'
import { lostBotToolLoginProblems, lostBotToolLogins } from '../bots/tool-oauth/bot-tool-lost-login'
import { getMainHttpClient } from '../network/http-client'

const PROBE_TIMEOUT_MS = 15_000
const MAX_HTTP_BODY_BYTES = 64 * 1024
const MAX_STDIO_BUFFER_BYTES = 64 * 1024
const MAX_STDERR_BYTES = 512
const SERVER_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
const CLIENT_INFO = { name: 'Orca', version: '1' }

const JsonRpcReplySchema = lazyZodSchema(() =>
  z.object({
    jsonrpc: z.literal('2.0'),
    id: z.union([z.number(), z.string()]),
    result: z.unknown().optional(),
    error: z
      .object({
        code: z.number().optional(),
        message: z.string().optional()
      })
      .optional()
  })
)

type ServerTarget = { id: string; server: BotToolServer }

async function loadMcpTypes() {
  return await import('@modelcontextprotocol/sdk/types.js')
}

async function listTargets(
  folder: string,
  only: ReadonlySet<string> | null | undefined
): Promise<ServerTarget[]> {
  const snapshot = await readBotToolsSnapshot(folder)
  const seen = new Set<string>()
  const targets: ServerTarget[] = []
  for (const { server, extras } of botToolEntries(snapshot)) {
    const rawId =
      typeof extras.id === 'string' && SERVER_ID_PATTERN.test(extras.id) ? extras.id : null
    if (!rawId || seen.has(rawId)) {
      continue
    }
    seen.add(rawId)
    if (only && !only.has(rawId)) {
      continue
    }
    targets.push({ id: rawId, server })
  }
  return targets
}

/** Valid host-list server ids matching `only` (or all ids when `only` is omitted/null). */
export async function listMcpHostServerIds(
  folder: string,
  only?: ReadonlySet<string> | null
): Promise<Set<string>> {
  const targets = await listTargets(folder, only)
  return new Set(targets.map((target) => target.id))
}

function errorDetail(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError') {
      return 'Timed out'
    }
    const cause =
      'cause' in error && error.cause instanceof Error ? error.cause.message : undefined
    return cause ? `${error.message}: ${cause}` : error.message || error.name
  }
  return String(error)
}

function hasAuthorizationHeader(headers: Record<string, string>): boolean {
  return Object.keys(headers).some((key) => key.toLowerCase() === 'authorization')
}

function combineSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  return signal
    ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal])
    : AbortSignal.timeout(timeoutMs)
}

async function verifyInitializePayload(
  payload: string,
  initializeResultSchema: { safeParse: (value: unknown) => { success: boolean } }
): Promise<BotToolProblem | null> {
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(payload)
  } catch {
    return { kind: 'failed', detail: 'Not a valid MCP server response' }
  }
  const reply = JsonRpcReplySchema.safeParse(parsedJson)
  if (!reply.success || reply.data.id !== 1) {
    return { kind: 'failed', detail: 'Not a valid MCP server response' }
  }
  if (reply.data.error) {
    return { kind: 'failed', detail: reply.data.error.message || 'MCP error' }
  }
  if (!initializeResultSchema.safeParse(reply.data.result).success) {
    return { kind: 'failed', detail: 'Not a valid MCP server response' }
  }
  return null
}

async function readBoundedInitializeBody(
  response: Response,
  initializeResultSchema: { safeParse: (value: unknown) => { success: boolean } }
): Promise<BotToolProblem | null> {
  const contentType = response.headers.get('content-type') ?? ''
  const isSse = /^text\/event-stream/i.test(contentType)
  const isJson = /^application\/json/i.test(contentType)
  if (!isSse && !isJson) {
    return { kind: 'failed', detail: `Unexpected content-type: ${contentType || 'none'}` }
  }
  const reader = response.body?.getReader()
  if (!reader) {
    return { kind: 'failed', detail: 'Empty MCP response body' }
  }
  const decoder = new TextDecoder()
  let text = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (value) {
        text += decoder.decode(value, { stream: !done })
      }
      if (isSse) {
        // Parse completed SSE event frames as soon as they arrive so open streams finish promptly.
        const parts = text.split(/\r?\n\r?\n/)
        const complete = parts.slice(0, -1)
        for (const frame of complete) {
          const dataLines = frame
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
          if (dataLines.length === 0) {
            continue
          }
          const data = dataLines.join('\n').trim()
          if (!data || data === '[DONE]') {
            continue
          }
          return await verifyInitializePayload(data, initializeResultSchema)
        }
        text = parts[parts.length - 1] ?? ''
      }
      if (text.length > MAX_HTTP_BODY_BYTES) {
        return { kind: 'failed', detail: 'MCP initialize response too large' }
      }
      if (done) {
        break
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  const trimmed = text.trim()
  if (isSse) {
    const dataLines = trimmed
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
    if (dataLines.length === 0) {
      return { kind: 'failed', detail: 'Empty MCP event stream' }
    }
    return await verifyInitializePayload(dataLines.join('\n').trim(), initializeResultSchema)
  }
  return await verifyInitializePayload(trimmed, initializeResultSchema)
}

export async function probeHttpMcpServer(
  url: string,
  headers: Record<string, string>,
  options: { signal?: AbortSignal; fetch?: typeof globalThis.fetch } = {}
): Promise<BotToolProblem | null> {
  const send =
    options.fetch ??
    ((target: string | URL, init?: RequestInit) => getMainHttpClient().fetch(String(target), init))
  const signal = combineSignal(options.signal, PROBE_TIMEOUT_MS)
  const { LATEST_PROTOCOL_VERSION, InitializeResultSchema } = await loadMcpTypes()
  let response: Response
  try {
    response = await send(url, {
      method: 'POST',
      redirect: 'manual',
      credentials: 'omit',
      signal,
      headers: {
        ...headers,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': LATEST_PROTOCOL_VERSION
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: CLIENT_INFO
        }
      })
    })
  } catch (error) {
    options.signal?.throwIfAborted()
    return { kind: 'failed', detail: errorDetail(error) }
  }
  if (response.status === 401) {
    await response.body?.cancel().catch(() => undefined)
    return hasAuthorizationHeader(headers)
      ? { kind: 'failed', detail: `HTTP ${response.status} ${response.statusText}`.trim() }
      : { kind: 'sign-in' }
  }
  if (response.status < 200 || response.status >= 300) {
    await response.body?.cancel().catch(() => undefined)
    return { kind: 'failed', detail: `HTTP ${response.status} ${response.statusText}`.trim() }
  }
  try {
    return await readBoundedInitializeBody(response, InitializeResultSchema)
  } catch (error) {
    options.signal?.throwIfAborted()
    return { kind: 'failed', detail: errorDetail(error) }
  }
}

export async function probeStdioMcpServer(
  server: Extract<BotToolServer, { command: string }>,
  cwd: string,
  options: { signal?: AbortSignal } = {}
): Promise<BotToolProblem | null> {
  const { LATEST_PROTOCOL_VERSION, InitializeResultSchema } = await loadMcpTypes()
  const signal = combineSignal(options.signal, PROBE_TIMEOUT_MS)
  return await new Promise<BotToolProblem | null>((resolve, reject) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let child: ReturnType<typeof spawn> | null = null

    const finish = (outcome: BotToolProblem | null, abortError?: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      signal.removeEventListener('abort', onAbort)
      if (child && !child.killed && child.exitCode === null) {
        child.kill()
      }
      if (abortError !== undefined) {
        reject(abortError)
      } else {
        resolve(outcome)
      }
    }

    const onAbort = (): void => {
      if (options.signal?.aborted) {
        finish(null, options.signal.reason ?? new DOMException('Aborted', 'AbortError'))
      } else {
        finish({ kind: 'failed', detail: 'Timed out' })
      }
    }

    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })

    try {
      child = spawn(server.command, [...server.args], {
        cwd,
        env: { ...process.env, ...server.env },
        stdio: ['pipe', 'pipe', 'pipe']
      })
    } catch (error) {
      finish({ kind: 'failed', detail: errorDetail(error) })
      return
    }

    child.on('error', (error) => {
      finish({ kind: 'failed', detail: errorDetail(error) })
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-MAX_STDERR_BYTES)
    })
    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) {
        return
      }
      stdout += chunk.toString('utf8')
      const lines = stdout.split(/\r?\n/)
      stdout = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) {
          continue
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(trimmed)
        } catch {
          continue
        }
        const reply = JsonRpcReplySchema.safeParse(parsed)
        if (!reply.success || reply.data.id !== 1) {
          continue
        }
        if (reply.data.error) {
          finish({ kind: 'failed', detail: reply.data.error.message || 'MCP error' })
          return
        }
        finish(
          InitializeResultSchema.safeParse(reply.data.result).success
            ? null
            : { kind: 'failed', detail: 'Not a valid MCP server response' }
        )
        return
      }
      if (stdout.length > MAX_STDIO_BUFFER_BYTES) {
        finish({ kind: 'failed', detail: 'MCP initialize response too large' })
      }
    })
    child.on('exit', (code) => {
      const lastLine = stderr
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .at(-1)
      finish({
        kind: 'failed',
        detail: lastLine || `Process exited (${code ?? 'signal'}) before MCP initialize`
      })
    })

    const request = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO
      }
    })
    child.stdin?.write(`${request}\n`)
  })
}

export async function probeHostMcpServers(
  folder: string,
  options: { remote?: boolean; only?: ReadonlySet<string> | null; signal?: AbortSignal } = {}
): Promise<Record<string, BotToolProblem>> {
  const { remote = false, only = null, signal } = options
  const targets = (await listTargets(folder, only)).filter(
    ({ server }) => !remote || 'url' in server
  )
  if (targets.length === 0) {
    return {}
  }
  const servers = targets.map((target) => target.server)
  signal?.throwIfAborted()
  const reader = await readBotToolCredentialsReader(folder, servers)
  const lost = lostBotToolLoginProblems(servers, await lostBotToolLogins(reader, servers, signal))
  signal?.throwIfAborted()

  const problemsByName = new Map<string, BotToolProblem>()
  const redactionServers: BotToolServer[] = []

  await Promise.all(
    targets.map(async ({ server }) => {
      if (Object.hasOwn(lost, server.name)) {
        problemsByName.set(server.name, lost[server.name]!)
        redactionServers.push(server)
        return
      }
      if ('url' in server) {
        if (server.credential) {
          if (reader.unreadable(server.credential)) {
            problemsByName.set(server.name, {
              kind: 'failed',
              detail: 'Saved sign-in or key cannot be opened on this host.'
            })
            redactionServers.push(server)
            return
          }
          if (reader.oauth(server.credential)) {
            redactionServers.push(server)
            return
          }
        }
        const credential = server.credential ? reader.credential(server.credential) : null
        const url = credential?.url || server.url
        const headers = credential ? { ...credential.headers } : { ...server.headers }
        redactionServers.push({ ...server, url, headers })
        const problem = await probeHttpMcpServer(url, headers, { signal })
        if (problem) {
          problemsByName.set(server.name, problem)
        }
        return
      }
      redactionServers.push(server)
      const problem = await probeStdioMcpServer(server, folder, { signal })
      if (problem) {
        problemsByName.set(server.name, problem)
      }
    })
  )

  const redactedByName = redactBotToolProblems(problemsByName, redactionServers)
  const idByName = new Map(targets.map(({ id, server }) => [server.name, id]))
  return Object.fromEntries(
    Object.entries(redactedByName).flatMap(([name, problem]) => {
      const id = idByName.get(name)
      return id ? [[id, problem] as const] : []
    })
  )
}
