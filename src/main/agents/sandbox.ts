import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { delimiter, isAbsolute, join, relative, sep, dirname, basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { sandboxSchema, type Sandbox, type AgentConfig, type Agent } from '../../shared/types.ts'
import { install } from './install.ts'
import { probe } from './probe.ts'
import { catalog } from '../../shared/catalog.ts'

const win = process.platform === 'win32'
function inside(dir: string, file: string) {
  const rel = relative(realpathSync.native(dir), realpathSync.native(file))
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw Error('沙箱路径越界')
}
function safeDir(dir: string) {
  mkdirSync(dir, { recursive: true })
  if (lstatSync(dir).isSymbolicLink()) throw Error('沙箱目录不应是链接')
  return dir
}
function writeOwned(file: string, value: string) {
  const temp = file + '.' + randomUUID() + '.tmp'
  writeFileSync(temp, value, { flag: 'wx', mode: 0o600 })
  renameSync(temp, file)
}
// Never merge the desktop process environment with this object. In particular API tokens,
// personal provider configuration, agent plugin variables and inherited MCP settings stay out.
export function sandboxEnv(dir: string, parent = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  const keep =
    /^(COMSPEC|WINDIR|SYSTEMROOT|SystemDrive|ProgramFiles(\(x86\))?|PROCESSOR_ARCHITECTURE|PATHEXT|OS|NUMBER_OF_PROCESSORS|USERDOMAIN|USERNAME|LANG|LC_ALL|TZ)$/i
  for (const [key, value] of Object.entries(parent)) if (keep.test(key)) env[key] = value
  const path = (parent.PATH ?? parent.Path ?? '').split(delimiter).filter(p => isAbsolute(p))
  env.PATH = path
    .filter(
      p =>
        !/[\\/](?:\.codex|\.claude|\.opencode|\.pi|\.agents|\.qwen|\.gemini|\.dsh|\.copilot|AppData[\\/]Roaming[\\/]npm)(?:[\\/]|$)/i.test(
          p,
        ),
    )
    .join(delimiter)
  const sub = (name: string) => safeDir(join(dir, name))
  const home = sub('home')
  const tmp = sub('tmp')
  const config = (name: string) => safeDir(join(home, name))
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    APPDATA: sub('roaming'),
    LOCALAPPDATA: sub('local'),
    XDG_DATA_HOME: sub('data'),
    XDG_CONFIG_HOME: sub('config'),
    XDG_CACHE_HOME: sub('cache'),
    XDG_STATE_HOME: sub('state'),
    TEMP: tmp,
    TMP: tmp,
    TMPDIR: tmp,
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    DO_NOT_TRACK: '1',
    NO_UPDATE_NOTIFIER: '1',
    npm_config_userconfig: join(home, '.npmrc'),
    npm_config_cache: sub('npm-cache'),
    NoDefaultCurrentDirectoryInExePath: '1',
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
    GIT_TERMINAL_PROMPT: '0',
    PI_CODING_AGENT_DIR: config('.pi-agent'),
    CODEX_HOME: config('.codex'),
    DSH_HOME: config('.dsh'),
    OPENCODE_CONFIG_DIR: config('.opencode'),
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    CLAUDE_CONFIG_DIR: config('.claude'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    GEMINI_CLI_HOME: home,
    QWEN_CODE_HOME: home,
    COPILOT_HOME: config('.copilot'),
  })
  if (win) {
    env.HOMEDRIVE = home.slice(0, 2)
    env.HOMEPATH = home.slice(2)
  }
  return env
}
const start = '# >>> Tandem managed MCP'
const end = '# <<< Tandem managed MCP'
export function writeCodexProfile(env: NodeJS.ProcessEnv, box: Sandbox) {
  const file = join(env.CODEX_HOME!, 'config.toml')
  if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw Error('配置文件不能是链接')
  const old = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const a = old.indexOf(start),
    b = old.indexOf(end)
  if ((a >= 0 || b >= 0) && (a < 0 || b < a))
    throw Error('沙箱 MCP 配置标记不完整，请检查独立目录中的 config.toml')
  const custom = (a < 0 ? old : old.slice(0, a) + old.slice(b + end.length)).trim()
  const fresh =
    custom ||
    [
      'cli_auth_credentials_store = "file"',
      'mcp_oauth_credentials_store = "file"',
      '[skills.bundled]',
      'enabled = false',
    ].join('\n')
  const servers = box.servers
    .map(s => '[mcp_servers.' + s.name + ']\nurl = ' + JSON.stringify(new URL(s.url).href))
    .join('\n\n')
  const value = [fresh, '', start, servers, end, ''].join('\n')
  if (old !== value) writeOwned(file, value)
}

export class AgentSandboxes {
  base: string
  constructor(base: string) {
    this.base = base
  }
  private paths(box: Sandbox) {
    const s = sandboxSchema.parse(box)
    const dir = safeDir(join(safeDir(this.base), s.id))
    inside(this.base, dir)
    const env = sandboxEnv(dir)
    const tools = safeDir(join(dir, 'tools'))
    const manifest = join(dir, 'runtime.json')
    return { dir, env, tools, manifest }
  }
  async provision(box: Sandbox) {
    const { dir, env, tools, manifest } = this.paths(box)
    if (existsSync(manifest)) throw Error('沙箱已初始化，请检测或新建另一份')
    if (box.agent === 'codex') writeCodexProfile(env, box)
    const p = await install(tools, box.agent, 'native', '', env)
    inside(dir, p.path)
    const folder = basename(dirname(dirname(dirname(p.path))))
    writeOwned(manifest, JSON.stringify({ agent: box.agent, folder, version: catalog[box.agent].version }))
    return p
  }
  open(box: Sandbox, expected: Agent = box.agent, purpose: 'execute' | 'catalog' = 'execute') {
    if (box.agent !== expected) throw Error('所选沙箱与 Agent 不一致，请重新分配 Bot')
    const { dir, env, tools, manifest } = this.paths(box)
    const failure = '未找到独立安装的 CLI，请重新配置沙箱。不会改用个人环境。'
    if (!existsSync(manifest) || lstatSync(manifest).isSymbolicLink()) throw Error(failure)
    const meta = JSON.parse(readFileSync(manifest, 'utf8'))
    if (
      meta.agent !== expected ||
      typeof meta.folder !== 'string' ||
      !/^[0-9][A-Za-z0-9.-]+-[a-zA-Z0-9]{6}$/.test(meta.folder)
    )
      throw Error(failure)
    const executable = join(
      tools,
      box.agent,
      meta.folder,
      'node_modules',
      '.bin',
      box.agent + (win ? '.cmd' : ''),
    )
    if (!existsSync(executable)) throw Error(failure)
    inside(dir, executable)
    const config: AgentConfig = { host: 'native', executable, model: '', distro: '' }
    if (purpose === 'execute' && box.agent === 'codex') writeCodexProfile(env, box)
    return { env, config, dir }
  }
  async check(box: Sandbox, agent: Agent = box.agent) {
    const runtime = this.open(box, agent)
    const p = await probe(agent, runtime.config, runtime.env)
    if (!p.ok) throw Error('独立 CLI 检测失败。' + (p.error || '请检查沙箱'))
    return { ...runtime, probe: p }
  }
}
