import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { parse as toml } from 'smol-toml'
import { parse as jsonc, type ParseError } from 'jsonc-parser'
import type { Catalog, Registration, Service } from '../../shared/mcp.ts'

type Obj = Record<string, unknown>
export const obj = (v: unknown): Obj =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {}
const hash = (v: string) => createHash('sha256').update(v).digest('hex')
const badConfig = '注册配置不完整或格式不受支持，请在来源应用中检查。'
const unresolved = '需要来源应用提供变量、凭据或交互式授权。'
const shell = '请使用独立可执行文件或包管理器，不支持 Shell 脚本命令。'
const unsupported = '当前支持 stdio、Streamable HTTP 和 SSE。'
const windows = process.platform === 'win32'
export type LaunchConfig =
  | {
      transport: 'stdio'
      command: string
      args: string[]
      env: Record<string, string>
      cwd: string
    }
  | { transport: 'HTTP' | 'SSE'; address: string; headers: Record<string, string> }
export type RegistrationData = { info: Service; launch?: LaunchConfig; allow?: string[]; deny: string[] }
type FileSource = {
  key: string
  label: string
  file: string
  kind?: 'codex' | 'opencode' | 'vscode' | 'gemini'
}
type Profile = { home: string; env: NodeJS.ProcessEnv }

function sources({ home, env }: Profile): FileSource[] {
  const global = (field: string, fallback: string) =>
    env[field] && isAbsolute(env[field]) ? env[field]! : fallback
  const config = global('XDG_CONFIG_HOME', join(home, '.config'))
  const app = global(
    'APPDATA',
    windows
      ? join(home, 'AppData', 'Roaming')
      : process.platform === 'darwin'
        ? join(home, 'Library', 'Application Support')
        : config,
  )
  const standard = join(home, '.codex')
  const current = global('CODEX_HOME', standard)
  const files: FileSource[] = [
    { key: 'codex', label: 'Codex', file: join(current, 'config.toml'), kind: 'codex' },
    { key: 'claude', label: 'Claude Code', file: join(home, '.claude.json') },
    {
      key: 'claude-settings',
      label: 'Claude Code · 设置',
      file: join(global('CLAUDE_CONFIG_DIR', join(home, '.claude')), 'settings.json'),
    },
    { key: 'desktop', label: 'Claude Desktop', file: join(app, 'Claude', 'claude_desktop_config.json') },
    { key: 'cursor', label: 'Cursor', file: join(home, '.cursor', 'mcp.json') },
    { key: 'gemini', label: 'Gemini CLI', file: join(home, '.gemini', 'settings.json'), kind: 'gemini' },
    { key: 'qwen', label: 'Qwen Code', file: join(home, '.qwen', 'settings.json'), kind: 'gemini' },
    { key: 'dsh', label: 'DSH', file: join(home, '.dsh', 'mcp.json') },
    { key: 'opencode', label: 'OpenCode', file: join(config, 'opencode', 'opencode.json'), kind: 'opencode' },
    {
      key: 'opencode-jsonc',
      label: 'OpenCode · JSONC',
      file: join(config, 'opencode', 'opencode.jsonc'),
      kind: 'opencode',
    },
    { key: 'copilot', label: 'GitHub Copilot CLI', file: join(home, '.copilot', 'mcp-config.json') },
    { key: 'vscode', label: 'VS Code', file: join(app, 'Code', 'User', 'mcp.json'), kind: 'vscode' },
  ]
  if (current !== standard)
    files.push({
      key: 'codex-default',
      label: 'Codex · 默认目录',
      file: join(standard, 'config.toml'),
      kind: 'codex',
    })
  return files
}
function list(value: unknown, optional = false): string[] {
  if (value == null && optional) return []
  if (
    !Array.isArray(value) ||
    value.some(v => typeof v !== 'string' || v.length > 8192 || /[\0\r\n]/.test(v))
  )
    throw Error(badConfig)
  return value
}
function registration(
  source: FileSource,
  name: string,
  raw: unknown,
  profile: Profile,
  disabled: boolean,
): RegistrationData {
  const { home, env } = profile
  const v = obj(raw)
  const id = hash(source.key + '\0' + name).slice(0, 32)
  const signature = hash(id + '\0' + source.file + '\0' + JSON.stringify(raw))
  const transport: Service['transport'] = v.command
    ? 'stdio'
    : v.type === 'sse' || v.sseUrl || (source.kind === 'gemini' && v.url && !v.httpUrl && v.type !== 'http')
      ? 'SSE'
      : v.httpUrl || v.url
        ? 'HTTP'
        : '其他'
  const safe = name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48)
  const info: Service = { id, signature, name: safe || 'mcp', source: source.label, transport }
  const result: RegistrationData = { info, deny: [] }
  if (disabled || v.enabled === false || v.disabled === true) {
    info.issue = '来源已停用'
    return result
  }
  // Expand only values explicitly referenced by this per-user registration. No input,
  // command, file or project substitutions, and no execution during discovery.
  const variable = (key: unknown) => {
    if (
      typeof key !== 'string' ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
      !Object.hasOwn(env, key) ||
      !env[key]
    )
      throw Error(unresolved)
    return env[key]!
  }
  const expand = (x: unknown) => {
    if (typeof x !== 'string' || /[\0\r\n]/.test(x)) throw Error(badConfig)
    const value = x.replace(/\$?\{env:([A-Za-z_]\w*)\}|\$\{([A-Za-z_]\w*)\}/g, (_, a, b) => variable(a || b))
    if (/\$\{|\{(?:file|env):|[\0\r\n]/.test(value)) throw Error(unresolved)
    return value
  }
  const map = (data: unknown, fromEnv = false) => {
    const entries = Object.entries(obj(data)).map(([k, x]) => {
      if (!/^[A-Za-z_][\w.-]*$/.test(k) || ['__proto__', 'constructor', 'prototype'].includes(k))
        throw Error(badConfig)
      return [k, fromEnv ? variable(x) : expand(x)]
    })
    return Object.fromEntries(entries) as Record<string, string>
  }
  const file = (value: unknown) => {
    const resolved = expand(value).replace(/^~(?=[\\/])/, () => home)
    if (!isAbsolute(resolved) || /^\\\\/.test(resolved)) throw Error(badConfig)
    return resolved
  }
  try {
    if (v.enabled_tools != null || v.includeTools != null || v.tools != null) {
      const allowed = list(v.enabled_tools ?? v.includeTools ?? v.tools)
      if (!allowed.includes('*')) result.allow = allowed
    }
    result.deny = list(v.disabled_tools ?? v.excludeTools, true)
    if (transport === 'stdio') {
      let [command, ...args] = Array.isArray(v.command)
        ? list(v.command)
        : list([v.command, ...list(v.args, true)])
      command = expand(command).trim()
      if (
        /^cmd(?:\.exe)?$/i.test(command) &&
        /^\/c$/i.test(args[0]) &&
        /^(?:npx|npm|uvx)(?:\.cmd)?$/i.test(args[1])
      ) {
        command = args[1]
        args = args.slice(2)
      }
      if (
        !command ||
        (!isAbsolute(command) && !/^[-\w.]+$/.test(command)) ||
        /^\\\\/.test(command) ||
        /(^|[\\/])(cmd|bash|sh|zsh|powershell|pwsh|wscript|cscript|mshta)(\.exe)?$/i.test(command)
      )
        throw Error(shell)
      const inherited = Object.fromEntries(list(v.env_vars, true).map(k => [k, variable(k)]))
      const local = { ...inherited, ...map(v.environment ?? v.env) }
      if (
        Object.keys(local).some(k =>
          /^(?:node_options|ld_preload|dyld_insert_libraries|electron_run_as_node|path|pathext|comspec)$/i.test(
            k,
          ),
        )
      )
        throw Error(badConfig)
      result.launch = {
        transport,
        command,
        args: args.map(expand),
        env: local,
        cwd: v.cwd ? file(v.cwd) : home,
      }
    } else if (transport === 'HTTP' || transport === 'SSE') {
      if (['ws', 'websocket'].includes(String(v.type))) throw Error(unsupported)
      const url = new URL(expand(v.httpUrl ?? v.sseUrl ?? v.url))
      if (
        url.username ||
        url.password ||
        url.hash ||
        !(
          url.protocol === 'https:' ||
          (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
        )
      )
        throw Error('远程服务需使用 HTTPS，本机可使用回环地址。')
      const headers = { ...map(v.http_headers ?? v.headers), ...map(v.env_http_headers, true) }
      if (
        Object.keys(headers).some(k =>
          /^(host|connection|transfer-encoding|content-length|origin|mcp-session-id|mcp-protocol-version)$/i.test(
            k,
          ),
        )
      )
        throw Error(badConfig)
      if (v.bearer_token_env_var) headers.Authorization = 'Bearer ' + variable(v.bearer_token_env_var)
      result.launch = { transport, address: url.href, headers }
    } else throw Error(unsupported)
  } catch (e) {
    const message = e instanceof Error ? e.message : ''
    info.issue = [
      badConfig,
      unresolved,
      shell,
      unsupported,
      '远程服务需使用 HTTPS，本机可使用回环地址。',
    ].includes(message)
      ? message
      : badConfig
  }
  return result
}
function currentProfile(): Profile {
  const env = process.env
  if (env.TANDEM_TEST_HIDDEN === '1' && env.TANDEM_DATA_DIR)
    return { home: join(env.TANDEM_DATA_DIR, 'registry'), env: {} }
  return { home: homedir(), env }
}
export async function scanRegistry(profile: Profile = currentProfile()) {
  const warnings: string[] = []
  const groups = await Promise.all(
    sources(profile).map(async source => {
      try {
        const meta = await stat(source.file)
        if (!meta.isFile() || meta.size > 12 * 1024 * 1024) throw Error()
        const input = (await readFile(source.file, 'utf8')).replace(/^\uFEFF/, '')
        const errors: ParseError[] = []
        const data = obj(
          source.kind === 'codex' ? toml(input) : jsonc(input, errors, { allowTrailingComma: true }),
        )
        if (errors.length) throw Error()
        const group =
          source.kind === 'codex'
            ? data.mcp_servers
            : source.kind === 'opencode'
              ? (obj(data.mcp).servers ?? data.mcp)
              : source.kind === 'vscode'
                ? data.servers
                : data.mcpServers
        const disabled = list(data.disabledMcpServers, true)
        return Object.entries(obj(group)).map(([name, entry]) =>
          registration(source, name, entry, profile, disabled.includes(name)),
        )
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
          warnings.push(source.label + ' 的用户配置无法读取，请在来源应用中检查。')
        return []
      }
    }),
  )
  return { registrations: groups.flat(), warnings }
}
export async function discoverMcp(): Promise<Catalog> {
  const { registrations, warnings } = await scanRegistry()
  return { services: registrations.map(r => r.info), warnings }
}
export async function resolveService(ref: Registration, load = scanRegistry) {
  const { registrations } = await load()
  const item = registrations.find(r => r.info.id === ref.id)
  if (!item || item.info.signature !== ref.signature)
    throw Error('MCP 注册项已变更或移除，请重新发现、检测并授权。')
  if (item.info.issue || !item.launch) throw Error(item.info.issue || badConfig)
  return { ...item, launch: item.launch }
}
