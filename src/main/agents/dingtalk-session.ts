import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { z } from 'zod'
import { dingTalkId } from '../../shared/dingtalk.ts'
import { readTool, type DingTalkClient } from './dingtalk.ts'

const argsSchema = z.strictObject({
  name: z.literal(readTool),
  arguments: z.strictObject({ nodeId: z.string().max(4096) }),
  _meta: z.unknown().optional(),
})
const rpc = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string(),
  params: z.unknown().optional(),
})
const docTool = {
  name: readTool,
  description: '仅可读取本轮用户明确授权的钉钉文档。nodeId 为所给文档 URL 或节点 ID。返回 Markdown 正文。',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: {
    type: 'object',
    required: ['nodeId'],
    properties: { nodeId: { type: 'string' } },
    additionalProperties: false,
  },
}
export const sessionEnv = 'TANDEM_DINGTALK_SESSION_TOKEN'
// The bearer token and document allow-list live only as long as this one Codex process.
// Never put them in a shared CODEX_HOME, command line, trace, prompt or saved workflow.
export async function startDingTalkSession(
  ids: string[],
  onRead: (chars: number, ordinal: number) => void,
  client: DingTalkClient,
) {
  const allowed = new Set(ids)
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
        if (text.length > 32768) return status(413)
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
            serverInfo: { name: 'Tandem DingTalk', version: '1.0.0' },
          })
        }
        case 'ping':
          return result({})
        case 'tools/list':
          return result({ tools: [docTool] })
        case 'tools/call': {
          const call = argsSchema.safeParse(params)
          if (!call.success) return error(-32602, '仅支持 get_document_content(nodeId)')
          const raw = call.data.arguments.nodeId
          const nodeId = dingTalkId(raw) || raw
          if (!allowed.has(nodeId)) return error(-32602, '该链接不在本轮授权的钉钉资料内。')
          try {
            // Coalesce retries. Do not follow links returned by the tool or expand the scope.
            let read = requests.get(nodeId)
            if (!read) {
              read = client.read(nodeId)
              requests.set(nodeId, read)
            }
            const { content } = await read
            if (closed) return
            if (!seen.has(nodeId)) onRead(content.length, Array.from(allowed).indexOf(nodeId) + 1)
            seen.add(nodeId)
            return result({ content: [{ type: 'text', text: content }] })
          } catch {
            requests.delete(nodeId)
            return result({
              isError: true,
              content: [{ type: 'text', text: '读取失败，请检查钉钉文档权限、授权和服务状态。' }],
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
    const key = 'mcp_servers.dingtalk-doc.'
    const args = [
      '-c',
      key + 'url=' + url,
      '-c',
      key + 'bearer_token_env_var=' + sessionEnv,
      '-c',
      key + 'required=true',
    ]
    return { url, token, args, complete: () => seen.size === allowed.size, close }
  } catch {
    close()
    throw Error('无法建立钉钉只读连接，请检查本机回环网络。')
  }
}
