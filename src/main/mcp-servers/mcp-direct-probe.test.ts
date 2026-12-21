import { describe, expect, it } from 'vitest'
import { probeHttpMcpServer, probeStdioMcpServer } from './mcp-direct-probe'

const VALID_RESULT = {
  protocolVersion: '2025-06-18',
  capabilities: {},
  serverInfo: { name: 'test-mcp', version: '1.0.0' }
}

function jsonResponse(body: unknown, status = 200, statusText = 'OK'): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { 'content-type': 'application/json' }
  })
}

describe('mcp-direct-probe', () => {
  it('accepts a valid JSON MCP initialize response', async () => {
    const problem = await probeHttpMcpServer(
      'http://localhost:8085/mcp',
      { Authorization: 'Bearer secret' },
      { fetch: async () => jsonResponse({ jsonrpc: '2.0', id: 1, result: VALID_RESULT }) }
    )
    expect(problem).toBeNull()
  })

  it('accepts a valid SSE MCP initialize event', async () => {
    const sse = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: VALID_RESULT })}\n\n`
    const problem = await probeHttpMcpServer(
      'http://localhost:8085/mcp',
      {},
      {
        fetch: async () =>
          new Response(sse, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' }
          })
      }
    )
    expect(problem).toBeNull()
  })

  it('returns sign-in on 401 without Authorization and failed when Authorization was sent', async () => {
    const noAuth = await probeHttpMcpServer(
      'http://localhost:8085/mcp',
      {},
      { fetch: async () => new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' }) }
    )
    expect(noAuth).toEqual({ kind: 'sign-in' })

    const withAuth = await probeHttpMcpServer(
      'http://localhost:8085/mcp',
      { Authorization: 'Bearer bad' },
      { fetch: async () => new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' }) }
    )
    expect(withAuth).toEqual({ kind: 'failed', detail: 'HTTP 401 Unauthorized' })
  })

  it('reports non-2xx HTTP status and non-MCP payloads', async () => {
    const forbidden = await probeHttpMcpServer(
      'http://localhost:8085/mcp',
      {},
      { fetch: async () => new Response('Forbidden', { status: 403, statusText: 'Forbidden' }) }
    )
    expect(forbidden).toEqual({ kind: 'failed', detail: 'HTTP 403 Forbidden' })

    const html = await probeHttpMcpServer(
      'http://localhost:8085/',
      {},
      {
        fetch: async () =>
          new Response('<html>hi</html>', { status: 200, headers: { 'content-type': 'text/html' } })
      }
    )
    expect(html?.kind).toBe('failed')
  })

  it('probes stdio MCP servers and reports missing executables', async () => {
    const missing = await probeStdioMcpServer(
      { name: 'missing', command: 'orca-nonexistent-mcp-bin-xyz', args: [] },
      process.cwd()
    )
    expect(missing?.kind).toBe('failed')
    expect(missing?.detail).toMatch(/ENOENT/)

    const script = [
      'process.stdin.setEncoding("utf8");',
      'let buf = "";',
      'process.stdin.on("data", (d) => {',
      '  buf += d;',
      '  if (buf.includes("\\n")) {',
      `    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: ${JSON.stringify(VALID_RESULT)} }) + "\\n");`,
      '    process.exit(0);',
      '  }',
      '});'
    ].join('')
    const ok = await probeStdioMcpServer(
      { name: 'ok', command: process.execPath, args: ['-e', script] },
      process.cwd()
    )
    expect(ok).toBeNull()
  })
})
