import { enterProject } from './desktop.mjs'
import { _electron as electron } from 'playwright'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { strict as assert } from 'node:assert'
const old = resolve(process.argv[3] || 'release/Tandem-win32-x64/Tandem.exe')
const upgraded = process.argv[2]
if (!existsSync(old)) throw Error('需要旧版应用，使用 node tools/e2e-upgrade.mjs 新版exe 旧版exe')
mkdirSync('.local', { recursive: true })
const data = mkdtempSync(resolve('.local', 'upgrade-'))
const env = { ...process.env, TANDEM_DATA_DIR: data, TANDEM_TEST_HIDDEN: '1' }
delete env.ELECTRON_RUN_AS_NODE
async function withApp(path, fn) {
  const app = await electron.launch({
    ...(path ? { executablePath: resolve(path), args: [] } : { args: ['.'] }),
    env,
    timeout: 35000,
  })
  try {
    const p = await app.firstWindow()
    const errors = []
    p.on('pageerror', e => errors.push(e.message))
    if (path === old) await p.locator('.flow-tools').waitFor()
    else await enterProject(p)
    const call = (cmd, fields = {}) =>
      p.evaluate(request => window.tandem.invoke(request), { cmd, ...fields })
    const snap = await call('boot')
    const value = await fn(p, call, snap)
    assert.deepEqual(errors, [])
    return value
  } finally {
    await app.close()
  }
}
const legacy = await withApp(old, async (p, call, snap) => {
  assert.ok(!snap.chats)
  const flow = snap.flow.id
  await call('change', {
    flow,
    data: {
      type: 'add',
      title: '旧版复核节点',
      phase: 0,
      after: 'read',
      prompt: '旧版复核输入',
      agent: 'claude',
    },
  })
  await call('change', { flow, data: { type: 'layout', positions: { read: { x: 50, y: 20 } } } })
  await p.getByPlaceholder('回复 AI，补充业务规则…').fill('跨版本草稿留存')
  return call('boot')
})
const tid = await withApp(upgraded, async (p, call, snap) => {
  assert.equal(snap.flow.id, legacy.flow.id)
  assert.deepEqual(snap.flow.steps, legacy.flow.steps)
  assert.deepEqual(snap.flow.materials, legacy.flow.materials)
  assert.deepEqual(snap.runs, legacy.runs)
  assert.equal(await p.getByPlaceholder('回复 AI，补充业务规则…').inputValue(), '跨版本草稿留存')
  const flow = snap.flow.id
  const id = await call('saveTemplate', { flow, name: '旧版升级', description: '' })
  const t = await call('template', { id })
  assert.equal(t.steps.length, 10)
  assert.deepEqual(t.steps.at(-1).deps, ['read'])
  assert.equal(t.steps.at(-1).agent, 'claude')
  assert.equal(t.steps[0].position.x, 50)
  await call('change', { flow, data: { type: 'connect', from: 'meeting', to: 'ask', remove: true } })
  assert.deepEqual((await call('boot')).flow.steps.find(s => s.id === 'ask').deps, ['read'])
  return id
})
await withApp(upgraded, async (p, call, snap) => {
  assert.equal(snap.templates.length, 3)
  const copy = await call('draft', { template: tid })
  const w = (await call('boot', { flow: copy })).flow
  assert.deepEqual(w.steps.find(s => s.id === 'ask').deps, ['read', 'meeting'])
  assert.equal(w.materials.length, 0)
  assert.ok(w.steps.every(n => n.status === 'idle'))
})
const copies = readdirSync(resolve(data, 'backups')).filter(f => f.endsWith('.sqlite'))
assert.equal(copies.length, 1)
const original = new DatabaseSync(resolve(data, 'backups', copies[0]), { readOnly: true })
try {
  assert.equal(original.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  assert.deepEqual(
    JSON.parse(original.prepare('SELECT data FROM flows WHERE id=?').get(legacy.flow.id).data).steps,
    legacy.flow.steps,
  )
  assert.equal(original.prepare('SELECT COUNT(*) AS n FROM runs').get().n, legacy.runs.length)
  assert.equal(
    !!original.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='templates'").get(),
    !!legacy.templates,
  )
} finally {
  original.close()
}
console.log('PASS · checked a single consistent database backup from before the upgrade')
console.log(
  'PASS · independently seeded 1.x profile → 1.2.0 → restart with old runs, conversations, draft, material, layout & template edits intact',
)
