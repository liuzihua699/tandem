import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { z } from 'zod'
import type { Grant } from '../../shared/mcp.ts'
import { linksFor } from '../../shared/mcp.ts'
import { ensureReader, openService, readUsing, type McpClient } from './mcp-client.ts'

const argsSchema = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).optional() })
const rpc = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string(),
  params: z.unknown().optional(),
})

type RecordRead = (server: string, tool: string, chars: number, ordinal: number) => void

async function serve(
  grant: Grant,
  allowed: ReturnType<typeof linksFor>,
  index: number,
  client: McpClient,
  onRead: RecordRead,
) {
  const rule = grant.reader
  const exposed = grant.tools.map(name => client.tools.find(t => t.name === name)?.definition)
  if (exposed.some(t => !t)) throw Error('沙箱中的 MCP 工具已变更，请重新检测并授权。')
  if (rule && allowed.length) {
    ensureReader(client, rule)
    if (new Set(allowed.map(e => e.value)).size !== allowed.length)
      throw Error('多份资料的末段 ID 相同，请将链接参数改为完整路径或限定域名。')
    exposed.push({
      name: rule.tool,
      description:
        '仅可读取本次提供的资料链接。按提示传入' +
        (rule.part === 'last' ? '路径末段 ID' : '去掉查询参数的 URL') +
        '，返回正文。',
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: { [rule.argument]: { type: 'string' } },
        required: [rule.argument],
        additionalProperties: false,
      },
    })
  }
  const sessionEnv = 'TANDEM_MCP_SESSION_TOKEN_' + index
  const token = randomBytes(32).toString('hex')
  const seen = new Set<string>()
  const requests = new Map<string, Promise<{ content: string }>>()
  let url = '',
    closed = false
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const status = (code: number) => {
      res.writeHead(code).end()
    }
    if (closed || req.url !== '/mcp' || 'http://' + req.headers.host + '/mcp' !== url) return status(404)
    if (req.headers.origin !== undefined) return status(403)
    if (req.headers.authorization !== 'Bearer ' + token) return status(401)
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return status(405)
    }
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return status(415)
    try {
      let text = ''
      req.setEncoding('utf8')
      for await (const data of req) {
        text += data
        if (text.length > 1024 * 1024) return status(413)
      }
      const parsed = rpc.safeParse(JSON.parse(text))
      if (!parsed.success) return status(400)
      const { id, method, params } = parsed.data
      if (id === undefined) return status(method.startsWith('notifications/') ? 202 : 400)
      const send = (body: object) => {
        if (closed || res.destroyed) return
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ jsonrpc: '2.0', id, ...body }))
      }
      const result = (result: object) => send({ result })
      const error = (code: number, message: string) => send({ error: { code, message } })
      switch (method) {
        case 'initialize': {
          const requested = z.object({ protocolVersion: z.string() }).safeParse(params)
          const version = requested.success ? requested.data.protocolVersion : ''
          return result({
            protocolVersion: ['2025-03-26', '2025-06-18', '2025-11-25'].includes(version)
              ? version
              : '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'Tandem MCP', version: '1.0.0' },
          })
        }
        case 'ping':
          return result({})
        case 'tools/list':
          return result({ tools: exposed })
        case 'tools/call': {
          const call = argsSchema.safeParse(params)
          if (!call.success) return error(-32602, '工具参数无效。')
          const { name, arguments: args = {} } = call.data
          if (grant.tools.includes(name)) {
            try {
              return result(await client.call(name, args))
            } catch {
              return result({
                isError: true,
                content: [{ type: 'text', text: 'MCP 调用失败，请检查参数、权限和来源服务。' }],
              })
            }
          }
          if (
            !rule ||
            name !== rule.tool ||
            Object.keys(args).length !== 1 ||
            typeof args[rule.argument] !== 'string'
          )
            return error(-32602, '此工具或参数未获授权。')
          const raw = args[rule.argument]
          const match = allowed.find(m => raw === m.value || raw === m.url)
          if (!match) return error(-32602, '链接不在本轮资料授权范围内。')
          const key = match.value
          try {
            let read = requests.get(key)
            if (!read) {
              read = readUsing(client, rule, key)
              requests.set(key, read)
            }
            const { content } = await read
            if (closed) return
            if (!seen.has(key)) onRead(grant.name, rule.tool, content.length, allowed.indexOf(match) + 1)
            seen.add(key)
            return result({ content: [{ type: 'text', text: content }] })
          } catch {
            requests.delete(key)
            return result({
              isError: true,
              content: [{ type: 'text', text: '读取失败，请检查文档权限、读取规则和服务状态。' }],
            })
          }
        }
        default:
          return error(-32601, '不支持此操作')
      }
    } catch {
      if (!res.headersSent) status(400)
    }
  })
  function close() {
    if (closed) return
    closed = true
    server.close()
    server.closeAllConnections()
    client.close()
    requests.clear()
  }
  try {
    await new Promise<void>((ok, fail) => {
      server.once('error', fail)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', fail)
        ok()
      })
    })
    server.on('error', close)
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error()
    url = 'http://127.0.0.1:' + addr.port + '/mcp'
    const key = 'mcp_servers.' + grant.name + '.'
    const args = [
      '-c',
      key + 'url=' + url,
      '-c',
      key + 'bearer_token_env_var=' + sessionEnv,
      '-c',
      key + 'required=true',
    ]
    return { env: { [sessionEnv]: token }, args, complete: () => seen.size === allowed.length, close }
  } catch {
    close()
    throw Error('无法建立本次 MCP 沙箱连接，请检查本机回环网络。')
  }
}

// One authenticated loopback endpoint per selected service and process. No credentials,
// discovery paths or transport arguments are written into the shared sandbox profile.
export async function startMcpSession(
  grants: Grant[],
  links: string[],
  onRead: RecordRead,
  signal?: AbortSignal,
  open = openService,
) {
  const sessions: Awaited<ReturnType<typeof serve>>[] = []
  const close = () => {
    for (const session of sessions) session.close()
  }
  const scope = [...new Set(links)]
  try {
    for (const g of grants) {
      const allowed = g.reader ? linksFor(g.reader, scope, grants) : []
      if (!g.tools.length && !allowed.length) continue
      if (signal?.aborted) throw Error('已停止')
      const client = await open(g, signal)
      try {
        sessions.push(await serve(g, allowed, sessions.length, client, onRead))
      } catch (e) {
        client.close()
        throw e
      }
    }
    if (signal?.aborted) throw Error('已停止')
    return {
      env: Object.assign({}, ...sessions.map(s => s.env)) as Record<string, string>,
      args: sessions.flatMap(s => s.args),
      complete: () => sessions.every(s => s.complete()),
      close,
    }
  } catch (e) {
    close()
    throw e
  }
}
