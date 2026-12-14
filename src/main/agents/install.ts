import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { delimiter, join, win32, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Agent, AgentConfig, Probe } from '../../shared/types.ts'
import { catalog, packageSpec, npmRegistry } from '../../shared/catalog.ts'
import { cleanLog } from './stream.ts'
import { nativeCommand, wslProgram, distroArgs, linuxPath, envForChild } from './process.ts'
import { probe } from './probe.ts'

const win = process.platform === 'win32'
const active = new Set<Agent>()
export const installing = () => active.size > 0
export const installArgs = (a: Agent) => [
  'install',
  '--prefix',
  '.',
  '--no-audit',
  '--no-fund',
  '--no-package-lock',
  '--no-save',
  '--registry',
  npmRegistry,
  ...(catalog[a].scripts ? [] : ['--ignore-scripts']),
  packageSpec(a),
]
function npmPath() {
  const dirs = [
    ...(process.env.PATH || '').split(delimiter),
    join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs'),
  ]
  const npm = dirs
    .map(s => s.replace(/^"|"$/g, ''))
    .filter(isAbsolute)
    .map(p => join(p, win ? 'npm.cmd' : 'npm'))
    .find(existsSync)
  if (!npm) throw Error('未找到 npm。请先安装 Node.js，重启 Tandem 后重试。')
  return npm
}
function run(
  file: string,
  args: string[],
  cwd?: string,
  verbatim?: boolean,
  timeout = 30000,
  env?: NodeJS.ProcessEnv,
) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        cwd,
        env: env ?? envForChild(),
        windowsHide: true,
        windowsVerbatimArguments: verbatim,
        encoding: 'utf8',
        timeout,
        maxBuffer: 12 * 1024 * 1024,
      },
      (error, out, err) => {
        if (error)
          reject(
            Error(
              cleanLog(
                error.killed
                  ? '命令超时，请检查代理和网络后重试'
                  : (err || out || error.message).replace(/\x00/g, '').trim().slice(-1400),
              ),
            ),
          )
        else resolve(out)
      },
    )
    child.stdin?.end()
  })
}
// Only pinned catalog entries are accepted. Each attempt gets a fresh prefix, with no global npm changes.
export async function install(
  base: string,
  agent: Agent,
  host: 'native' | 'wsl',
  distro = '',
  env?: NodeJS.ProcessEnv,
): Promise<Probe> {
  if (!Object.hasOwn(catalog, agent)) throw Error('未知工具')
  if (active.has(agent)) throw Error('此工具正在下载')
  active.add(agent)
  try {
    const args = installArgs(agent)
    let executable = ''
    if (host === 'native') {
      const npm = npmPath()
      const dest = join(base, agent)
      mkdirSync(dest, { recursive: true })
      const dir = mkdtempSync(join(dest, catalog[agent].version + '-'))
      const cmd = nativeCommand(npm, args)
      await run(cmd.program, cmd.args, dir, cmd.verbatim, 600000, env)
      executable = join(dir, 'node_modules', '.bin', agent + (win ? '.cmd' : ''))
      if (!existsSync(executable))
        throw Error('包已下载，但没有找到 ' + agent + ' 入口。请检查平台与 Node.js 版本。')
    } else {
      const script =
        linuxPath +
        [
          'set -eu',
          'command -v npm >/dev/null || { echo "WSL 中未找到 npm，请先安装 Node.js" >&2; exit 1; }',
          'dest="$HOME/.local/share/tandem/agents/$1/$2"',
          'name="$1"',
          'shift 2',
          'mkdir -p -- "$dest"',
          'cd -- "$dest"',
          'npm "$@"',
          'test -x "$dest/node_modules/.bin/$name"',
          'echo "TANDEM_PATH=$dest/node_modules/.bin/$name"',
        ].join('\n')
      const text = await run(
        wslProgram,
        [...distroArgs(distro), '--exec', 'bash', '-c', script, 'tandem', agent, randomUUID(), ...args],
        undefined,
        false,
        600000,
      )
      executable =
        text
          .trimEnd()
          .split('\n')
          .at(-1)
          ?.match(/^TANDEM_PATH=(\/[^\n\r]+)$/)?.[1] || ''
      if (!executable) throw Error('没有找到 WSL 中的安装结果')
    }
    const p = await probe(agent, { host, executable, distro, model: '' }, env)
    if (!p.ok) throw Error('已安装至 ' + executable + '，版本检测失败。' + p.error)
    return p
  } finally {
    active.delete(agent)
  }
}
function invoke(p: Probe, args: string[], env?: NodeJS.ProcessEnv) {
  if (p.host === 'native') {
    const cmd = nativeCommand(p.path, args)
    return run(cmd.program, cmd.args, env?.HOME, cmd.verbatim, 30000, env)
  }
  return run(wslProgram, [
    ...distroArgs(p.distro),
    '--exec',
    'bash',
    '-c',
    linuxPath + 'exec "$@"',
    'tandem',
    p.path,
    ...args,
  ])
}
export function parseModels(agent: Agent, text: string): string[] {
  let ids: string[] = []
  if (agent === 'codex') {
    const data = JSON.parse(text)
    ids = (Array.isArray(data) ? data : data.models || [])
      .filter((m: any) => m.visibility !== 'hide' && !m.hidden)
      .map((m: any) => m.slug || m.id)
  } else if (agent === 'gemini') {
    ids = Array.from(text.matchAll(/^([\w.-]+)\s+\(/gm), m => m[1])
  } else if (agent === 'pi') {
    ids = text
      .split(/\r?\n/)
      .map(l => l.trim().split(/\s+/))
      .filter(row => row.length > 1 && !/^(provider|[-─]+)$/i.test(row[0]))
      .map(([provider, id]) => provider + '/' + id)
  } else if (agent === 'opencode') {
    ids = text
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(id => id.includes('/'))
  }
  return [
    ...new Set(ids.filter(s => typeof s === 'string' && /^[a-zA-Z0-9][\w.\-/:+@]{0,139}$/.test(s))),
  ].slice(0, 2000)
}
export async function discoverModels(a: Agent, cfg: AgentConfig, env?: NodeJS.ProcessEnv) {
  const args = catalog[a].list
  if (!args) return []
  const p = await probe(a, cfg, env)
  if (!p.ok) throw Error(p.error || '未找到 CLI')
  const standalone = a === 'opencode' && /\bv?2\.\d+\./i.test(p.version)
  return parseModels(a, await invoke(p, standalone ? [...args, '--standalone'] : args, env))
}
export async function configureAgent(
  a: Agent,
  cfg: AgentConfig,
  base: string,
  existingProject = false,
  env?: NodeJS.ProcessEnv,
) {
  const p = await probe(a, cfg, env)
  if (!p.ok) throw Error(p.error || '未找到 CLI')
  const args = catalog[a].config
  if (!win) throw Error('请在终端打开 ' + a + ' ' + args.join(' '))
  if (existingProject) {
    if (!isAbsolute(base) || !existsSync(base)) throw Error('工程目录不存在')
  } else mkdirSync(base, { recursive: true })
  const file = p.host === 'native' ? p.path : wslProgram
  let argv = args
  if (p.host === 'wsl') {
    const path = (
      await run(wslProgram, [
        ...distroArgs(p.distro),
        '--exec',
        'bash',
        '-c',
        linuxPath + 'printf "%s" "$PATH"',
      ])
    ).trim()
    argv = [...distroArgs(p.distro), '--cd', base, '--exec', 'env', 'PATH=' + path, p.path, ...args]
  }
  // Configuration is interactive. cmd's start opens a separate console for the selected executable.
  if ([file, ...argv].some(v => /["%!^&|<>\r\n]/.test(v))) throw Error('安装路径含特殊字符，请在原终端配置')
  const cmd = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
  const q = (s: string) => '"' + s + '"'
  await new Promise<void>((ok, bad) => {
    const proc = spawn(cmd, ['/d', '/s', '/c', '"start "Tandem" ' + [file, ...argv].map(q).join(' ') + '"'], {
      cwd: base,
      env: env ?? envForChild(),
      windowsHide: true,
      windowsVerbatimArguments: true,
      stdio: 'ignore',
    })
    proc.once('error', bad)
    proc.once('exit', code => (code === 0 ? ok() : bad(Error('无法打开配置窗口'))))
  })
}
