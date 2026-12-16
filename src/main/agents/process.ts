import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { win32 } from 'node:path'
import type { Agent, Probe, Result, Trace } from '../../shared/types.ts'
import { Stream } from './stream.ts'

export type Command = {
  env?: NodeJS.ProcessEnv
  redact?: string
  program: string
  args: string[]
  host: 'native' | 'wsl'
  cwd: string
  agent: Agent
  timeoutMs: number
  distro?: string
  verbatim?: boolean
  marker?: string
  dshMode?: 'workspace-write' | 'read-only'
  display?: string
}
export type Job = { result: Promise<Result>; cancel: () => void }

export function cliArgs(
  agent: Agent,
  model: string,
  write: boolean,
  version = '',
  detachedChat = false,
  dshPatch = '',
): string[] {
  const custom = model ? ['--model', model] : []
  switch (agent) {
    case 'codex':
      return [
        'exec',
        '--json',
        '--ephemeral',
        '--skip-git-repo-check',
        '--sandbox',
        write ? 'workspace-write' : 'read-only',
        '--color',
        'never',
        ...custom,
        '-',
      ]
    case 'claude':
      return [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--include-partial-messages',
        '--no-session-persistence',
        '--permission-mode',
        write ? 'acceptEdits' : 'plan',
        '--tools',
        write ? 'Read,Glob,Grep,Edit,Write,Bash' : 'Read,Glob,Grep',
        ...custom,
      ]
    case 'dsh':
      if (model && !dshPatch) throw Error('缺少 DSH 本次调用的模型配置')
      return [
        '--profile',
        'headless',
        ...(dshPatch ? ['--patch', dshPatch] : []),
        '--permission-mode',
        write ? 'workspace-write' : 'read-only',
        '--approval-policy',
        'never',
        '--json',
        '-',
      ]
    case 'pi':
      return [
        '--print',
        '--mode',
        'json',
        '--no-session',
        '--no-extensions',
        ...(/\bv?0\.\d+\./i.test(version) ? [] : ['--no-mcp']),
        ...(detachedChat
          ? ['--no-tools']
          : ['--tools', write ? 'read,grep,find,ls,edit,write,bash' : 'read,grep,find,ls']),
        ...custom,
      ]
    case 'gemini':
    case 'qwen':
      return [
        '--output-format',
        'stream-json',
        '--approval-mode',
        write ? (agent === 'gemini' ? 'auto_edit' : 'auto-edit') : 'plan',
        ...(agent === 'gemini' && detachedChat ? ['--skip-trust'] : []),
        ...custom,
        '-p',
        '请按输入要求执行',
      ]
    case 'opencode':
      return [
        'run',
        ...(/\bv?2\.\d+\./i.test(version) ? ['--standalone'] : []),
        '--format',
        'json',
        '--agent',
        write ? 'build' : 'plan',
        ...custom,
      ]
    case 'copilot':
      return [
        '--output-format',
        'json',
        '--no-ask-user',
        '--available-tools',
        write ? 'view,grep,glob,edit,create' : 'view,grep,glob',
        '--allow-tool',
        'read',
        ...(write ? ['--allow-tool', 'write'] : []),
        ...custom,
      ]
  }
}
export const wslProgram = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wsl.exe')
export const distroArgs = (name?: string) => (name ? ['--distribution', name] : [])
// WSL launched from Explorer has no interactive nvm initialisation. Keep Windows PATH out of CLI selection.
export const linuxPath = String.raw`
export PATH="$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.bun/bin:$HOME/.npm-global/bin:/usr/local/bin:/usr/bin:/bin"
for v in $(ls -1d "$HOME"/.nvm/versions/node/v*/bin 2>/dev/null | sort -V); do
  if [ -x "$v/node" ]; then export PATH="$v:$PATH"; fi
done
`
export function nativeCommand(path: string, args: string[]) {
  if (process.platform !== 'win32' || !/\.(bat|cmd)$/i.test(path)) return { program: path, args }
  // The shell receives only fixed CLI switches, a validated model id, and the path to a user-selected npm shim.
  if (/["%!^&|<>\r\n]/.test(path)) throw Error('请使用无特殊字符的 CLI 路径或 .exe')
  const encoded = args.map((a, i) => {
    if (args[i - 1] === '-c' && /^model_provider=[A-Za-z][a-zA-Z0-9_-]{0,63}$/.test(a)) return a
    if (
      args[i - 1] === '-c' &&
      /^model_providers\.tandem_[0-9a-f]{32}\.(?:name=Tandem|wire_api=responses|env_key=TANDEM_PROVIDER_KEY|base_url=https?:\/\/[a-zA-Z0-9._:\[\]/~-]+)$/i.test(
        a,
      )
    )
      return a
    // Fixed, generated Codex overrides only. Keep the general model/argument allow-list intact.
    if (
      args[i - 1] === '-c' &&
      /^mcp_servers\.[a-zA-Z0-9_-]{1,48}\.(?:url=http:\/\/127\.0\.0\.1:\d{1,5}\/mcp|bearer_token_env_var=TANDEM_MCP_SESSION_TOKEN_\d{1,2}|required=true)$/.test(
        a,
      )
    )
      return a
    if (
      args[i - 1] === '--patch' &&
      win32.isAbsolute(a) &&
      /^tandem-dsh-[a-f0-9-]+\.yml$/.test(win32.basename(a)) &&
      !/["%!^&|<>\r\n]/.test(a)
    )
      return '"' + a + '"'
    if (/[^a-zA-Z0-9_./,:@+#\-\u4e00-\u9fff]/.test(a)) throw Error('请使用无特殊字符的 CLI 路径或模型 ID')
    return a
  })
  return {
    program: win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'),
    args: ['/d', '/s', '/c', '""' + path + '" ' + encoded.join(' ') + '"'],
    verbatim: true,
  }
}
export function makeCommand(p: Probe, cwd: string, args: string[], timeoutMs: number): Command {
  if (!p.ok) throw Error(p.error || '未找到执行器')
  // Older DSH releases use an environment variable instead of CLI permission options.
  let dshMode: Command['dshMode']
  if (p.agent === 'dsh' && p.dshPermissionFlags === false) {
    const flag = args.indexOf('--permission-mode')
    if (flag < 0 || args[flag + 2] !== '--approval-policy') throw Error('缺少 DSH 权限设置')
    dshMode = args[flag + 1] === 'workspace-write' ? 'workspace-write' : 'read-only'
    args = [...args.slice(0, flag), ...args.slice(flag + 4)]
  }
  const display = [dshMode && 'DSH_PERMISSION_MODE=' + dshMode, p.path, ...args].filter(Boolean).join(' ')
  if (p.host === 'native')
    return {
      ...nativeCommand(p.path, args),
      agent: p.agent,
      host: 'native',
      cwd,
      timeoutMs,
      dshMode,
      display,
    }
  const marker = 'TANDEM-' + randomUUID() + '-'
  const patch = args.indexOf('--patch')
  const translate =
    patch >= 0 && p.agent === 'dsh'
      ? 'argv=("$@")\nargv[' +
        (patch + 2) +
        ']=$(wslpath -au "${argv[' +
        (patch + 2) +
        ']}") || exit 2\nset -- "${argv[@]}"'
      : ''
  const run =
    linuxPath +
    `
export TANDEM_RUN_MARK="$1"
shift
${dshMode ? 'export DSH_PERMISSION_MODE=' + dshMode : ''}
${translate}
exec setsid --wait bash -c 'printf "%s%s\\n" "$TANDEM_RUN_MARK" "$$" >&2; exec "$@"' tandem-cli "$@"`
  return {
    program: wslProgram,
    host: 'wsl',
    cwd,
    agent: p.agent,
    timeoutMs,
    distro: p.distro,
    marker,
    display,
    args: [
      ...distroArgs(p.distro),
      '--cd',
      cwd,
      '--exec',
      'bash',
      '-c',
      run,
      'tandem',
      marker,
      p.path,
      ...args,
    ],
  }
}

export function envForChild() {
  const env = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } as NodeJS.ProcessEnv
  for (const key of Object.keys(env)) {
    if (
      key.startsWith('ELECTRON_') ||
      key.startsWith('TANDEM_') ||
      ['NODE_OPTIONS', 'NODE_CHANNEL_FD', 'VITE_DEV_SERVER_URL', 'CODEX_THREAD_ID', 'CLAUDECODE'].includes(
        key,
      )
    )
      delete env[key]
  }
  return env
}

// Guard against accidental pushes from native and WSL agents, including old
// workspaces. This is scoped to child Git commands, not a network sandbox.
export function issueAgentEnv(source: NodeJS.ProcessEnv, agent: Agent, host: Command['host']) {
  const env = { ...source }
  for (const key of Object.keys(env)) {
    if (
      /^(GIT_(?:CONFIG.*|ASKPASS|SSH.*)|SSH_ASKPASS)$/i.test(key) ||
      (agent !== 'copilot' && /^(?:GH|GITHUB)_(?:ENTERPRISE_)?TOKEN$/i.test(key))
    )
      delete env[key]
  }
  const git = [
    ['push.default', 'nothing'],
    ['protocol.tandem-disabled.allow', 'never'],
    ['remote.origin.pushurl', 'tandem-disabled://push'],
    ['credential.helper', ''],
    ...['https://github.com/', 'ssh://git@github.com/', 'git@github.com:'].map(prefix => [
      'url.tandem-disabled://push/.pushInsteadOf',
      prefix,
    ]),
  ]
  const policy: Record<string, string> = {
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: String(git.length),
    GH_PROMPT_DISABLED: '1',
  }
  // Copilot can rely on the local GitHub session for inference.
  if (agent !== 'copilot')
    policy.GH_CONFIG_DIR = host === 'native' && process.platform === 'win32' ? 'NUL' : '/dev/null'
  git.forEach(([key, value], i) => {
    policy['GIT_CONFIG_KEY_' + i] = key
    policy['GIT_CONFIG_VALUE_' + i] = value
  })
  if (host === 'wsl') {
    const inherited = (env.WSLENV || '').split(':').filter(entry => entry && !(entry.split('/')[0] in policy))
    env.WSLENV = [...inherited, ...Object.keys(policy).map(key => key + '/u')].join(':')
  }
  return { ...env, ...policy } as NodeJS.ProcessEnv
}

function killTree(pid: number, fallback: () => void) {
  if (process.platform === 'win32') {
    const killer = spawn(
      win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
      ['/pid', String(pid), '/t', '/f'],
      { windowsHide: true, stdio: 'ignore' },
    )
    killer.on('error', fallback)
    killer.on('close', code => {
      if (code !== 0) fallback()
    })
    setTimeout(fallback, 1300).unref()
  } else {
    try {
      process.kill(-pid, 'SIGTERM')
    } catch {}
  }
}
export function launch(command: Command, prompt: string, emit: (trace: Trace) => void): Job {
  const c = spawn(command.program, command.args, {
    cwd: command.cwd,
    stdio: 'pipe',
    env: {
      ...(command.env ?? envForChild()),
      ...(command.dshMode ? { DSH_PERMISSION_MODE: command.dshMode } : {}),
    },
    windowsHide: true,
    windowsVerbatimArguments: command.verbatim,
    detached: process.platform !== 'win32',
    shell: false,
  })
  const clean = (value: string) => (command.redact ? value.replaceAll(command.redact, '[redacted]') : value)
  const stream = new Stream(command.agent, trace =>
    emit(
      command.redact
        ? { ...trace, title: clean(trace.title), detail: trace.detail && clean(trace.detail) }
        : trace,
    ),
  )
  let cancelled = false,
    timeout = false,
    ended = false,
    pgid = '',
    error: string | undefined
  function stop() {
    if (ended || !c.pid) return
    const pid = c.pid
    const fallback = () => {
      if (!ended && c.exitCode === null) {
        try {
          c.kill()
        } catch {}
      }
    }
    if (command.host !== 'wsl') {
      killTree(pid, fallback)
      return
    }
    if (!pgid) {
      setTimeout(() => {
        if (!ended && !pgid) killTree(pid, fallback)
      }, 7500).unref()
      return
    }
    // Verify this process group belongs to our invocation before stopping a Linux worker.
    const script =
      'if grep -zFqx "TANDEM_RUN_MARK=$2" "/proc/$1/environ" 2>/dev/null; then kill -TERM -- "-$1"; sleep 1; kill -KILL -- "-$1" 2>/dev/null || true; fi'
    const k = spawn(
      wslProgram,
      [...distroArgs(command.distro), '--exec', 'bash', '-c', script, 'tandem', pgid, command.marker!],
      { windowsHide: true, stdio: 'ignore' },
    )
    k.on('error', () => {
      if (!ended) killTree(pid, fallback)
    })
    setTimeout(() => {
      if (!ended) killTree(pid, fallback)
    }, 4500).unref()
  }
  const timer = setTimeout(() => {
    timeout = true
    stop()
  }, command.timeoutMs)
  const result = new Promise<Result>(resolve => {
    const out = createInterface({ input: c.stdout, crlfDelay: Infinity })
    const err = createInterface({ input: c.stderr, crlfDelay: Infinity })
    out.on('line', l => {
      try {
        stream.line(clean(l))
      } catch {
        stream.diagnostic('收到无法解析的 CLI 事件')
      }
    })
    err.on('line', l => {
      if (command.marker && l.startsWith(command.marker) && /^\d+$/.test(l.slice(command.marker.length))) {
        pgid = l.slice(command.marker.length)
        if (cancelled || timeout) stop()
      } else stream.diagnostic(clean(l.replace(/\0/g, '')))
    })
    const finish = (value: Result) => {
      if (ended) return
      ended = true
      clearTimeout(timer)
      resolve(
        command.redact
          ? { ...value, text: clean(value.text), error: value.error && clean(value.error) }
          : value,
      )
    }
    c.on('error', e => finish({ status: 'error', text: '', error: e.message }))
    c.stdin.on('error', e => {
      if ((e as NodeJS.ErrnoException).code !== 'EPIPE') error = e.message
    })
    c.on('close', code => {
      if (cancelled) return finish({ status: 'cancelled', text: '', error: '由用户停止，未确认执行结果' })
      if (timeout || error)
        return finish({
          status: 'error',
          text: '',
          error: timeout ? '运行超时，已请求停止，请检查实际改动' : error,
        })
      finish(stream.end(code))
    })
    c.stdin.end(prompt, 'utf8')
  })
  return {
    result,
    cancel: () => {
      if (!cancelled && !ended) {
        cancelled = true
        stop()
      }
    },
  }
}
