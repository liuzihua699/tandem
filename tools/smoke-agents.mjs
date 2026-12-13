/** Optional test. Makes one model request per selected CLI in an empty test directory. */
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { probe } from '../src/main/agents/probe.ts'
import { cliArgs, makeCommand, launch } from '../src/main/agents/process.ts'
import { agents, defaults } from '../src/shared/types.ts'

if (!process.argv.includes('--live'))
  throw Error('Explicit --live is required. This will use the configured model service.')
const selected = process.argv.slice(2).filter(x => agents.includes(x))
const prompt =
  'Connectivity test. Do not use tools or read any files. Respond with just the literal text TANDEM_OK, no formatting.'
const dir = mkdtempSync(join(tmpdir(), 'Tandem-CLI-'))
for (const agent of selected.length ? selected : agents) {
  const cfg = defaults.agents[agent]
  const p = await probe(agent, cfg)
  const cwd = join(dir, agent)
  mkdirSync(cwd)
  if (!p.ok) {
    console.log(agent, 'NOT FOUND')
    process.exitCode = 1
    continue
  }
  const events = []
  const cmd = makeCommand(p, cwd, cliArgs(agent, '', false), 80000)
  const started = Date.now()
  const { result } = launch(cmd, prompt, e => events.push(e))
  const res = await result
  const ok = res.status === 'success' && res.text.trim() === 'TANDEM_OK'
  const classify = text => {
    for (const [category, pattern] of Object.entries({
      auth: /credential|log ?in|API.?key|401|403|authen|unauthor|token expired|login|令牌|认证|登录/i,
      quota: /429|quota|credit|balance|exceeded|insufficient|overloaded|usage limit|余额/i,
      network: /connect|network|socket|ENOTFOUND|ECONN|timeout|timed out|超时/i,
      argument: /unrecognized|unexpected argument|invalid option|not supported|not a valid|unknown option/i,
      runtime: /no such|cannot find|not found|worktree|directory|WSL|ENOENT/i,
    }))
      if (pattern.test(text)) return category
    return 'other'
  }
  const failure = [
    res.error,
    res.text,
    ...events.filter(e => e.kind === 'error' || e.kind === 'warning').map(e => e.detail),
  ].join('\n')
  console.log(
    agent,
    p.host,
    p.version,
    ok ? 'OK' : res.status + ' ' + classify(failure),
    Date.now() - started + 'ms',
    Object.fromEntries(
      [...new Set(events.map(e => e.kind))].map(k => [k, events.filter(e => e.kind === k).length]),
    ),
  )
  if (!ok) {
    process.exitCode = 1
    if (process.argv.includes('--diagnostics')) {
      const safeDetail = (res.error || events.filter(e => e.kind === 'warning').at(-1)?.detail || '')
        .replace(/https?:\/\/\S+/gi, '[url]')
        .replace(/[\w+_.-]+@[\w-]+\.[a-z.]+/gi, '[mail]')
        .replace(/[A-Za-z0-9+_\/=-]{18,}/g, '[id]')
      console.log(safeDetail.slice(0, 260))
    }
  }
}
