import { execFile, spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, win32 } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { dingTalkId, documentUrl } from '../../shared/dingtalk.ts'
import type { Source } from '../../shared/types.ts'
import { nativeCommand, wslProgram } from './process.ts'
import { nativePaths } from './probe.ts'

const run = promisify(execFile)
const windows = process.platform === 'win32'
export const readTool = 'get_document_content'
const missing = '未找到已启用的 dingtalk-doc。请先在本机 Codex 的 MCP 设置中登记并启用钉钉文档服务。'
const unsupported =
  '请检查 dingtalk-doc 配置。仅支持使用 Node.js 启动单个本机脚本的 stdio 服务，不能带 Shell 参数或其他启动配置。'
const noAccess = '钉钉拒绝读取。请检查文档分享权限和本机 dingtalk-doc 授权。'
const unavailable = '钉钉文档 MCP 未正常响应。请检查服务、网络和授权后重试。'
const privateName = /^(?:DINGTALK|DING|ALIDOCS|MCP|DOC|DTS|DWS)_[A-Z0-9_]+$/
const registrationSchema = z.object({
  enabled: z.boolean(),
  enabled_tools: z.array(z.string()).nullish(),
  disabled_tools: z.array(z.string()).nullish(),
  transport: z.object({
    type: z.literal('stdio'),
    command: z.string().regex(/^node(?:\.exe)?$/i),
    args: z.tuple([z.string().max(4096)]),
    env: z.record(z.string().regex(privateName), z.string()).nullish(),
    env_vars: z.array(z.string().regex(privateName)).nullish(),
    cwd: z.null().optional(),
  }),
})
export function parseRegistration(value: unknown) {
  const config = registrationSchema.safeParse(value)
  if (!config.success) throw Error(unsupported)
  const s = config.data
  if (!s.enabled) throw Error(missing)
  if (s.disabled_tools?.includes(readTool) || (s.enabled_tools && !s.enabled_tools.includes(readTool)))
    throw Error('本机 Codex 未授权 get_document_content，请检查钉钉 MCP 工具白名单。')
  const script = s.transport.args[0]
  if (
    !isAbsolute(script) ||
    !/\.[cm]?js$/i.test(script) ||
    /[\0\r\n]|(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(script) ||
    (windows && !/^(?:[a-z]:[\\/]|\/home\/)/i.test(script))
  )
    throw Error(unsupported)
  return s.transport
}
export function defaultDistro(output: string) {
  const matches = output.split(/\r?\n/).flatMap(line => line.match(/^\s*\*\s+([\w.-]+)\s+/)?.[1] || [])
  if (matches.length !== 1) throw Error('无法识别默认 WSL 发行版')
  return matches[0]
}
export function wslScript(path: string, distro: string) {
  if (
    !/^\/home\/[^/]+\/.+\.[cm]?js$/i.test(path) ||
    path
      .split('/')
      .slice(1)
      .some(p => !p || /[<>:"\\|?*\u0000-\u001f]|[ .]$/.test(p)) ||
    !/^[a-zA-Z0-9_][\w.-]{0,63}$/.test(distro)
  )
    throw Error(unsupported)
  return win32.join('\\\\wsl.localhost', distro, path)
}
type Launch = { node: string; script: string; env: NodeJS.ProcessEnv; mapped: boolean }
async function registered(signal?: AbortSignal): Promise<Launch> {
  // Only consult the user's named global registration, never a workspace's executable or .codex.
  // All subprocess diagnostics stay private, including the CLI's JSON and stderr.
  const home = homedir()
  const options = { windowsHide: true, cwd: home, timeout: 15000, maxBuffer: 256 * 1024, signal }
  const candidates = (tool: 'codex' | 'node') =>
    nativePaths(tool).filter(file => !/[\\/]node_modules[\\/]\.bin[\\/]/i.test(file))
  const node = candidates('node').find(file => !windows || /\.exe$/i.test(file))
  if (!node) throw Error('未检测到 Node.js，请安装 Node.js 后重启 Tandem。')
  let registration: unknown
  for (const file of candidates('codex').slice(0, 5)) {
    if (signal?.aborted) throw Error('已停止')
    try {
      const launch = nativeCommand(file, ['mcp', 'get', 'dingtalk-doc', '--json'])
      const result = await run(launch.program, launch.args, {
        ...options,
        windowsVerbatimArguments: launch.verbatim,
        encoding: 'utf8',
      })
      registration = JSON.parse(result.stdout)
      break
    } catch {}
  }
  if (!registration) throw Error(missing)
  const config = parseRegistration(registration)
  let script = config.args[0]
  const mapped = windows && script.startsWith('/')
  if (mapped) {
    try {
      const list = await run(wslProgram, ['--list', '--verbose'], { ...options, encoding: 'utf16le' })
      // Select only the marked default. Never execute a matching script in a different distro.
      script = wslScript(script, defaultDistro(list.stdout))
    } catch {
      throw Error('钉钉 MCP 使用 Linux 脚本，请检查默认 WSL 发行版。')
    }
  }
  try {
    await access(script)
  } catch {
    throw Error(
      mapped
        ? '默认 WSL 中未找到钉钉 MCP 脚本，请核对本机 Codex 的服务路径。'
        : '未找到钉钉 MCP 脚本，请核对本机 Codex 的服务路径。',
    )
  }
  const env: NodeJS.ProcessEnv = {}
  for (const name of config.env_vars ?? []) if (process.env[name]) env[name] = process.env[name]
  return { node, script, env: { ...env, ...config.env }, mapped }
}
type Json = Record<string, unknown>
function obj(value: unknown): Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {}
}
function failure(value: unknown) {
  const text = JSON.stringify(value ?? '').slice(0, 4096)
  return Error(
    /\b40[13]\b|forbidden|unauthori[sz]ed|permission|access.denied|无权|未授权|没有权限/i.test(text)
      ? noAccess
      : unavailable,
  )
}
export function extractDocument(result: unknown, nodeId: string) {
  const payload = obj(result)
  if (payload.isError) throw failure(result)
  let body = payload.structuredContent
  if (!body && Array.isArray(payload.content)) {
    const text = payload.content.find(x => obj(x).type === 'text')?.text
    try {
      body = JSON.parse(text)
    } catch {
      throw failure(text)
    }
  }
  const data = obj(body)
  if (data.success === false || data.error) throw failure(data)
  if (
    data.nodeId &&
    data.nodeId !== nodeId &&
    (typeof data.nodeId !== 'string' || dingTalkId(data.nodeId) !== nodeId)
  )
    throw Error('返回的文档与所选链接不一致，未导入。')
  if (typeof data.markdown !== 'string' || !data.markdown.trim() || data.markdown.includes('\0'))
    throw Error('没有读到有效的钉钉文档正文，请检查链接、权限和文档类型。')
  if (data.markdown.length > 150000) throw Error('文档超过 15 万字符，请分段导入。没有截断或保存正文。')
  const name =
    typeof data.title === 'string'
      ? data.title
          .replace(/[\0\r\n]/g, ' ')
          .trim()
          .slice(0, 90)
      : ''
  return { name: name || '钉钉文档', content: data.markdown }
}
export type DingTalkClient = {
  mapped: boolean
  read: (nodeId: string) => Promise<{ name: string; content: string }>
  close: () => void
}
// One stdio process per explicit preview, check or scoped execution. No raw MCP message is logged.
export async function openDingTalk(signal?: AbortSignal, load = registered): Promise<DingTalkClient> {
  if (signal?.aborted) throw Error('已停止')
  const cfg = await load(signal)
  if (signal?.aborted) throw Error('已停止')
  const env = { ...cfg.env }
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'LANG', 'TZ'])
    if (process.env[key]) env[key] = process.env[key]
  // The script receives only its own allow-listed registration variables. Never
  // rethrow spawn errors containing the actual path, raw env or server diagnostics.
  const launch = () =>
    spawn(cfg.node, [cfg.script], {
      cwd: homedir(),
      env,
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
  let child: ReturnType<typeof launch>
  try {
    child = launch()
  } catch {
    throw Error(unavailable)
  }
  let seq = 0,
    buffer = '',
    closed = false
  const calls = new Map<
    number,
    { resolve: (v: Json) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  function close(reason = unavailable) {
    if (closed) return
    closed = true
    signal?.removeEventListener('abort', abort)
    for (const pending of calls.values()) {
      clearTimeout(pending.timer)
      pending.reject(Error(reason))
    }
    calls.clear()
    child.stdin.destroy()
    child.stdout.destroy()
    child.kill()
  }
  const abort = () => close('已停止')
  signal?.addEventListener('abort', abort, { once: true })
  child.on('error', () => close())
  child.stdin.on('error', () => close())
  child.stdout.on('error', () => close())
  child.on('close', () => close())
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk
    if (buffer.length > 4 * 1024 * 1024) return close('钉钉 MCP 响应过大，请分段导入。')
    let i
    while ((i = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, i)
      buffer = buffer.slice(i + 1)
      if (!line.trim()) continue
      let reply: Json
      try {
        reply = obj(JSON.parse(line))
      } catch {
        return close()
      }
      if (typeof reply.id !== 'number' || reply.method) continue
      const pending = calls.get(reply.id)
      if (!pending) continue
      clearTimeout(pending.timer)
      calls.delete(reply.id)
      if (reply.error) pending.reject(failure(reply.error))
      else pending.resolve(obj(reply.result))
    }
  })
  function send(method: string, params: Json, id?: number) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  }
  function request(method: string, params: Json) {
    return new Promise<Json>((resolve, reject) => {
      if (closed) return reject(Error(unavailable))
      const id = ++seq
      calls.set(id, {
        resolve,
        reject,
        timer: setTimeout(() => close('钉钉 MCP 响应超时，请检查网络和授权。'), 30000),
      })
      send(method, params, id)
    })
  }
  try {
    const hello = await request('initialize', {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'Tandem', version: '1.4.1' },
      capabilities: {},
    })
    if (!hello.capabilities) throw Error(unavailable)
    send('notifications/initialized', {})
    const list = await request('tools/list', {})
    if (
      !Array.isArray(list.tools) ||
      !list.tools.some(t => obj(t).name === readTool && obj(obj(obj(t).inputSchema).properties).nodeId)
    )
      throw Error('钉钉 MCP 未提供 get_document_content(nodeId)，请检查服务和授权。')
    return {
      mapped: cfg.mapped,
      close: () => close(),
      async read(nodeId) {
        if (!/^[a-zA-Z0-9_-]{1,256}$/.test(nodeId)) throw Error('请提供有效的钉钉文档节点。')
        return extractDocument(await request('tools/call', { name: readTool, arguments: { nodeId } }), nodeId)
      },
    }
  } catch (e) {
    close()
    throw e
  }
}
export async function previewDingTalk(url?: string): Promise<Source> {
  const id = dingTalkId(url)
  if (!url || !id) throw Error('请使用钉钉文档的 HTTPS 原始链接，路径须为 /i/nodes/文档ID。')
  const client = await openDingTalk()
  try {
    return { ...(await client.read(id)), url: documentUrl(url), sourceType: 'web' }
  } finally {
    client.close()
  }
}
