import { execFile } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, isAbsolute } from 'node:path'
import type { Agent, AgentConfig, Probe } from '../../shared/types.ts'
import { linuxPath, nativeCommand, wslProgram, distroArgs, envForChild } from './process.ts'
import { cleanLog } from './stream.ts'

const win = process.platform === 'win32'
const home = process.env.USERPROFILE || process.env.HOME || homedir()
const versionOf = (text: string) =>
  text
    .split(/\r?\n/)
    .map(l => l.trim())
    .find(l => /\d+\.\d+/.test(l) && !l.includes('WARNING'))
    ?.slice(0, 140)
export function nativePaths(agent: Agent | 'node', override = '') {
  if (override && isAbsolute(override)) return [override]
  const name = override || agent
  const locations = [
    ...(process.env.PATH || '')
      .split(delimiter)
      .map(s => s.replace(/^"|"$/g, ''))
      .filter(isAbsolute),
    join(home, '.local', 'bin'),
    join(home, '.opencode', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links'),
    join(home, 'AppData', 'Roaming', 'npm'),
  ]
  const paths = locations.flatMap(dir =>
    (win ? ['.exe', '.cmd', '.bat', ''] : ['']).map(e => join(dir, name + e)),
  )
  if (win && agent === 'codex' && !override) {
    const root = join(home, 'AppData', 'Local', 'OpenAI', 'Codex', 'bin')
    try {
      const bundles = readdirSync(root)
        .map(d => join(root, d, 'codex.exe'))
        .filter(existsSync)
      paths.push(...bundles.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs))
    } catch {}
  }
  return [...new Set(paths)].filter(p => existsSync(p) && (!win || /\.(exe|cmd|bat)$/i.test(p)))
}
function run(file: string, args: string[], verbatim?: boolean, env?: NodeJS.ProcessEnv) {
  // WSL can cold-start here. DSH also runs both --version and --help in the same process.
  const timeout = file === wslProgram ? 45_000 : 20_000
  return new Promise<string>((resolve, reject) => {
    execFile(
      file,
      args,
      {
        windowsHide: true,
        env: env ?? envForChild(),
        cwd: env?.HOME,
        timeout,
        maxBuffer: 256 * 1024,
        encoding: 'utf8',
        windowsVerbatimArguments: verbatim,
      },
      (error, out, err) => {
        if (error?.killed && error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
          return reject(
            new Error((file === wslProgram ? 'WSL ' : '') + '检测超过 ' + timeout / 1000 + ' 秒，请重试'),
          )
        if (error)
          return reject(
            new Error(cleanLog((err || out || error.message || '启动失败').replace(/\0/g, '').slice(-500))),
          )
        resolve((out || err).trim())
      },
    )
  })
}
function versionCheck(agent: Agent, version: string, help?: string) {
  if (agent === 'dsh' && !help?.includes('--json'))
    throw Error('当前 DSH 不提供 headless --json，请指定 0.2 或兼容的 CLI')
  if (!version) throw Error('CLI 未返回版本信息')
  return agent === 'dsh'
    ? { dshPermissionFlags: !!help?.includes('--permission-mode') && help.includes('--approval-policy') }
    : {}
}
async function native(agent: Agent, config: AgentConfig, env?: NodeJS.ProcessEnv): Promise<Probe> {
  const list = nativePaths(agent, config.executable)
  let last = '未在系统路径找到 ' + agent
  for (const path of list.slice(0, 5))
    try {
      const exec = (args: string[]) => {
        const c = nativeCommand(path, args)
        return run(c.program, c.args, c.verbatim, env)
      }
      const version = versionOf(await exec(['--version'])) || ''
      const flags = versionCheck(
        agent,
        version,
        agent === 'dsh' ? await exec(['--profile', 'headless', '--help']) : undefined,
      )
      return { agent, ok: true, host: 'native', path, version, ...flags }
    } catch (e) {
      last = (e as Error).message
    }
  throw Error(last)
}
async function wsl(agent: Agent, config: AgentConfig): Promise<Probe> {
  const script =
    linuxPath +
    `
p=$(command -v -- "$1") || { echo "WSL 未找到 $1" >&2; exit 127; }
echo "TANDEM_BIN=$p"
"$p" --version || exit $?
if [ "$2" = "dsh" ]; then "$p" --profile headless --help 2>&1; fi
`
  const text = await run(wslProgram, [
    ...distroArgs(config.distro),
    '--exec',
    'bash',
    '-c',
    script,
    'tandem',
    config.executable || agent,
    agent,
  ])
  const path = text.match(/^TANDEM_BIN=([^\r\n]+)/m)?.[1]
  if (!path?.startsWith('/')) throw Error('未检测到 Linux 可执行路径')
  const version = versionOf(text.replace(/^TANDEM_BIN=.*$/m, '')) || ''
  const flags = versionCheck(agent, version, text)
  return { agent, ok: true, host: 'wsl', distro: config.distro, path, version, ...flags }
}
export async function probe(agent: Agent, config: AgentConfig, env?: NodeJS.ProcessEnv): Promise<Probe> {
  if (env && (config.host !== 'native' || !isAbsolute(config.executable)))
    throw Error('沙箱只允许运行独立安装的本机 CLI')
  const errors: string[] = []
  const shouldWsl =
    config.host === 'wsl' || (win && config.host === 'auto' && config.executable.startsWith('/'))
  if (!shouldWsl)
    try {
      return await native(agent, config, env)
    } catch (e) {
      errors.push((e as Error).message)
    }
  if (
    win &&
    config.host !== 'native' &&
    (!config.executable || shouldWsl || !isAbsolute(config.executable))
  ) {
    try {
      return await wsl(agent, config)
    } catch (e) {
      errors.push((e as Error).message)
    }
  }
  return {
    agent,
    ok: false,
    host: shouldWsl ? 'wsl' : 'native',
    path: config.executable,
    version: '',
    error: errors.join(' · ') || '执行器不可用',
  }
}
