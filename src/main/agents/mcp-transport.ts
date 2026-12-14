import { execFile, spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, win32 } from 'node:path'
import { promisify } from 'node:util'
import { nativeCommand, wslProgram } from './process.ts'
import { nativePaths } from './probe.ts'
import { obj, type LaunchConfig } from './mcp-registry.ts'

const run = promisify(execFile)
const windows = process.platform === 'win32'
const unsupported = '请检查默认 WSL 发行版和 MCP 脚本路径。'
const unavailable = 'MCP 未正常响应，请检查来源应用中的服务、网络和授权。'
const timeout = 'MCP 请求超时，请检查服务与网络。'
const denied = 'MCP 拒绝了访问，请在来源应用中确认授权。'
const tooLarge = 'MCP 响应过大，请缩小读取范围。'
const limit = 4 * 1024 * 1024
type Json = Record<string, unknown>
export type Transport = {
  request: (method: string, params: Json) => Promise<Json>
  notify: (method: string, params: Json) => Promise<void>
  close: () => void | Promise<void>
}
export function failure(value: unknown) {
  const text = JSON.stringify(value ?? '').slice(0, 4096)
  return Error(
    /\b40[13]\b|forbidden|unauthori[sz]ed|permission|access.denied|无权|未授权|没有权限/i.test(text)
      ? denied
      : unavailable,
  )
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

async function stdio(
  config: Extract<LaunchConfig, { transport: 'stdio' }>,
  signal?: AbortSignal,
): Promise<Transport> {
  let binary = config.command
  const args = [...config.args]
  if (!isAbsolute(binary)) {
    const name = windows ? binary.replace(/\.(exe|cmd|bat)$/i, '') : binary
    const paths = nativePaths('node', name).filter(p => !/[\\/]node_modules[\\/]\.bin[\\/]/i.test(p))
    binary = paths.find(p => !windows || /\.exe$/i.test(p)) || paths[0]
  }
  if (!binary) throw Error('找不到启动 MCP 的程序，请检查来源应用和系统 PATH。')
  if (windows && /^node\.exe$/i.test(basename(binary)) && args[0]?.startsWith('/home/')) {
    try {
      const info = await run(wslProgram, ['--list', '--verbose'], {
        windowsHide: true,
        timeout: 15000,
        maxBuffer: 262144,
        signal,
        encoding: 'utf16le',
      })
      args[0] = wslScript(args[0], defaultDistro(info.stdout))
      await access(args[0])
    } catch {
      throw Error(unsupported)
    }
  }
  // Launch npm through the Node executable where possible. No shell expansion of configuration strings.
  if (windows && /^(?:npm|npx)\.cmd$/i.test(basename(binary))) {
    const entry = join(dirname(binary), 'node_modules', 'npm', 'bin', basename(binary, '.cmd') + '-cli.js')
    const node = nativePaths('node').find(p => /\.exe$/i.test(p))
    if (node)
      try {
        await access(entry)
        args.unshift(entry)
        binary = node
      } catch {
        /* use the validated shim below */
      }
  }
  if (signal?.aborted) throw Error('已停止')
  const { program, args: argv, verbatim } = nativeCommand(binary, args)
  const env: NodeJS.ProcessEnv = {}
  for (const key of [
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'LANG',
    'TZ',
    'USERPROFILE',
    'HOME',
    'PATH',
    'APPDATA',
    'LOCALAPPDATA',
    'PATHEXT',
    'COMSPEC',
  ])
    if (process.env[key]) env[key] = process.env[key]
  Object.assign(env, config.env)
  const launch = () =>
    spawn(program, argv, {
      cwd: config.cwd,
      windowsVerbatimArguments: verbatim,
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
  const exited = new Promise<void>(resolve => child.once('close', () => resolve()))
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
    if (process.platform !== 'win32') {
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000)
      timer.unref()
      void exited.then(() => clearTimeout(timer))
    }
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
    if (buffer.length > 4 * 1024 * 1024) return close('MCP 响应过大，请分段导入。')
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
      if (reply.method && reply.id !== undefined) {
        child.stdin.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: reply.id,
            ...(reply.method === 'ping'
              ? { result: {} }
              : { error: { code: -32601, message: 'Unsupported method' } }),
          }) + '\n',
        )
        continue
      }
      if (typeof reply.id !== 'number') continue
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
        timer: setTimeout(() => close('MCP 响应超时，请检查网络和授权。'), 30000),
      })
      send(method, params, id)
    })
  }

  return {
    request,
    notify: async (method, params) => send(method, params),
    close: () => {
      close()
      return exited
    },
  }
}

type Remote = Extract<LaunchConfig, { transport: 'HTTP' | 'SSE' }>
async function* messages(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) throw Error(unavailable)
  const decoder = new TextDecoder()
  const stream = response.headers.get('content-type')?.includes('text/event-stream')
  let value = ''
  try {
    for (;;) {
      const chunk = await reader.read()
      value += decoder.decode(chunk.value, { stream: !chunk.done })
      if (value.length > limit) throw Error(tooLarge)
      if (stream) {
        let match
        while ((match = /\r?\n\r?\n/.exec(value))) {
          const lines = value.slice(0, match.index).split(/\r?\n/)
          value = value.slice(match.index + match[0].length)
          const event =
            lines
              .find(l => l.startsWith('event:'))
              ?.slice(6)
              .trim() || 'message'
          const data = lines
            .filter(l => l.startsWith('data:'))
            .map(l => l.slice(5).trimStart())
            .join('\n')
          if (data) yield { event, data }
        }
      }
      if (chunk.done) break
    }
    if (!stream && value) yield { event: 'message', data: value }
  } finally {
    await reader.cancel().catch(() => {})
  }
}
const check = (r: Response) => {
  if (!r.ok) throw Error(r.status === 401 || r.status === 403 ? denied : unavailable)
  return r
}
const result = (v: Json) => {
  if (v.error) throw failure(v.error)
  if (!v.result) throw Error(unavailable)
  return obj(v.result)
}
function http(cfg: Remote, signal?: AbortSignal): Transport {
  const controller = new AbortController()
  const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const close = () => controller.abort()
  let seq = 0,
    session = '',
    version = ''
  async function post(method: string, params: Json, notify = false): Promise<Json> {
    const id = notify ? undefined : ++seq
    const timer = AbortSignal.timeout(30000)
    try {
      const res = check(
        await fetch(cfg.address, {
          method: 'POST',
          redirect: 'error',
          headers: {
            ...cfg.headers,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(session ? { 'Mcp-Session-Id': session } : {}),
            ...(version ? { 'MCP-Protocol-Version': version } : {}),
          },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
          signal: AbortSignal.any([stop, timer]),
        }),
      )
      if (notify) {
        await res.body?.cancel()
        return {}
      }
      if (method === 'initialize') session = res.headers.get('mcp-session-id') || ''
      for await (const { data } of messages(res)) {
        const reply = obj(JSON.parse(data))
        if (reply.id !== id || reply.method) continue
        const v = result(reply)
        if (method === 'initialize' && typeof v.protocolVersion === 'string') version = v.protocolVersion
        return v
      }
      throw Error(unavailable)
    } catch (e) {
      if (stop.aborted) throw Error('已停止')
      if (timer.aborted) throw Error(timeout)
      throw remoteError(e)
    }
  }
  return {
    request: post,
    notify: async (m, p) => {
      await post(m, p, true)
    },
    close: () => {
      if (session && !stop.aborted) {
        void fetch(cfg.address, {
          method: 'DELETE',
          headers: { ...cfg.headers, 'Mcp-Session-Id': session, 'MCP-Protocol-Version': version },
          redirect: 'error',
          signal: AbortSignal.timeout(3000),
        })
          .then(r => r.body?.cancel())
          .catch(() => {})
        session = ''
      }
      close()
    },
  }
}
function remoteError(e: unknown) {
  return e instanceof Error && [denied, tooLarge, unavailable, timeout].includes(e.message)
    ? e
    : Error(unavailable)
}
// Legacy SSE has a long-lived inbound stream and a separate POST URL supplied by the server.
// Never send the registration's credentials to a different origin.
async function sse(cfg: Remote, signal?: AbortSignal): Promise<Transport> {
  const controller = new AbortController()
  const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  let seq = 0
  const calls = new Map<
    number,
    { resolve: (x: Json) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  let ready!: (url: string) => void, fail!: (e: Error) => void
  const opened = new Promise<string>((ok, no) => {
    ready = ok
    fail = no
  })
  const startup = setTimeout(() => close(Error(timeout)), 20000)
  function close(err = Error(unavailable)) {
    clearTimeout(startup)
    if (!controller.signal.aborted) controller.abort()
    fail(err)
    for (const p of calls.values()) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    calls.clear()
  }
  async function receive() {
    try {
      const res = check(
        await fetch(cfg.address, {
          headers: { ...cfg.headers, Accept: 'text/event-stream' },
          redirect: 'error',
          signal: stop,
        }),
      )
      for await (const { event, data } of messages(res)) {
        if (event === 'endpoint') {
          const u = new URL(data, cfg.address)
          if (u.origin !== new URL(cfg.address).origin || u.username || u.password) throw Error(unavailable)
          clearTimeout(startup)
          ready(u.href)
        } else if (event === 'message') {
          const reply = obj(JSON.parse(data))
          if (typeof reply.id !== 'number' || reply.method) continue
          const task = calls.get(reply.id)
          if (!task) continue
          clearTimeout(task.timer)
          calls.delete(reply.id)
          try {
            task.resolve(result(reply))
          } catch (e) {
            task.reject(remoteError(e))
          }
        }
      }
      close()
    } catch (e) {
      close(remoteError(e))
    }
  }
  void receive()
  const address = await opened
  async function post(method: string, params: Json, id?: number) {
    try {
      const res = check(
        await fetch(address, {
          method: 'POST',
          signal: AbortSignal.any([stop, AbortSignal.timeout(30000)]),
          headers: { ...cfg.headers, 'Content-Type': 'application/json' },
          redirect: 'error',
          body: JSON.stringify({ jsonrpc: '2.0', method, id, params }),
        }),
      )
      await res.body?.cancel()
    } catch (e) {
      throw remoteError(e)
    }
  }
  return {
    request: (method, params) =>
      new Promise((resolve, reject) => {
        if (stop.aborted) return reject(Error(unavailable))
        const id = ++seq
        calls.set(id, { resolve, reject, timer: setTimeout(() => close(Error(timeout)), 30000) })
        void post(method, params, id).catch(close)
      }),
    notify: post,
    close: () => close(),
  }
}
export async function connect(cfg: LaunchConfig, signal?: AbortSignal): Promise<Transport> {
  if (signal?.aborted) throw Error('已停止')
  return cfg.transport === 'stdio'
    ? stdio(cfg, signal)
    : cfg.transport === 'SSE'
      ? sse(cfg, signal)
      : http(cfg, signal)
}
