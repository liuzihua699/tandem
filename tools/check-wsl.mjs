// Optional Windows integration test against existing WSL installations. Runs with isolated home folders.
// The isolated wrapper serves its own model on Linux loopback and forwards the untouched CLI stdout.
import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { probe } from '../src/main/agents/probe.ts'
import { cliArgs, makeCommand, launch, wslProgram } from '../src/main/agents/process.ts'
import { temporaryDshModel } from '../src/main/agents/dsh.ts'
import { defaults } from '../src/shared/types.ts'
if (process.platform !== 'win32') throw Error('Run this optional check from Windows.')
const list = process.argv.slice(2)
if (!list.length || list.some(a => !['opencode', 'dsh'].includes(a))) throw Error('Pass dsh and/or opencode')
mkdirSync('.local', { recursive: true })
const cwd = mkdtempSync(resolve('.local', 'wsl-test-'))
const asLinux = file =>
  execFileSync(wslProgram, ['--exec', 'wslpath', '-au', file], { encoding: 'utf8', windowsHide: true }).trim()
const source = asLinux(resolve('tools/fixtures/wsl-loopback.cjs'))
for (const agent of list) {
  const p = await probe(agent, { ...defaults.agents[agent], host: 'wsl' })
  assert.ok(p.ok, p.error)
  const shim = join(cwd, 'isolated-' + agent)
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"
  writeFileSync(
    shim,
    [
      '#!/bin/bash',
      'set -eu',
      'home=$(mktemp -d)',
      'exec env -i HOME="$home" PATH="$PATH" DSH_PERMISSION_MODE="${DSH_PERMISSION_MODE:-}" node ' +
        quote(source) +
        ' ' +
        agent +
        ' ' +
        quote(p.path) +
        ' "$@"',
      '',
    ].join('\n'),
    { mode: 0o700 },
  )
  const model = 'fixture/loopback-secondary'
  const patch = agent === 'dsh' ? temporaryDshModel(model) : null
  try {
    const args = cliArgs(agent, model, false, p.version, false, patch?.path)
    const cmd = makeCommand({ ...p, path: asLinux(shim) }, cwd, args, 90000)
    const traces = []
    const result = await launch(cmd, 'TANDEM_LOCAL_WSL_CHECK', trace => traces.push(trace)).result
    assert.equal(result.status, 'success', result.error?.slice(-900))
    assert.ok(result.text.includes('WSL_LOCAL_OK'))
    console.log(
      'PASS',
      agent,
      p.version,
      'WSL local service, explicit model, isolated workspace and stdin protocol',
    )
  } finally {
    patch?.dispose()
  }
}
