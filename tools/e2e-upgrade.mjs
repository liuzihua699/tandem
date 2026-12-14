import { enterProject } from './desktop.mjs'
import { _electron as electron } from 'playwright'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { strict as assert } from 'node:assert'
import { Store } from '../src/main/store.ts'
const upgraded = process.argv[2]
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
    assert.ok(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(w => !w.isVisible())),
    )
    await enterProject(p)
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
// Snapshot exported by src/main/example.ts at v1.2.0 using a fresh in-memory Store.
// Keep v1.2's executable closed; it does not have the no-window test hook.
const legacy = JSON.parse(readFileSync(new URL('./fixtures/legacy-1.2.json', import.meta.url), 'utf8'))
// The template for this historical snapshot was a sample. Exercise the real-demand migration path.
legacy.flow.demo = false
legacy.flow.root = data
const path = resolve(data, 'studio.sqlite')
const seed = new Store(path)
for (const run of [...legacy.runs].reverse()) {
  seed.start(legacy.flow, run, '1.2 示例输入')
  seed.append(run.id, { kind: 'status', title: '历史运行记录', at: run.start })
}
seed.last = legacy.flow.id
seed.close()
const legacyDB = new DatabaseSync(path)
legacyDB.exec('PRAGMA user_version=2')
legacyDB.close()
const tid = await withApp(upgraded, async (p, call, snap) => {
  assert.equal(snap.flow.id, legacy.flow.id)
  assert.equal(snap.flow.agent, undefined)
  assert.equal(snap.flow.steps.find(n => n.id === 'spec').bot.agent, 'pi')
  assert.equal(snap.flow.steps.find(n => n.id === 'spec').bot.model, 'example-model')
  assert.deepEqual(
    snap.flow.steps.map(({ agent, bot, model, sandbox, ...rest }) => rest),
    legacy.flow.steps.map(({ agent, bot, model, sandbox, ...rest }) => rest),
  )
  assert.equal((await call('runInfo', { id: legacy.runs[0].id })).events[0].title, '历史运行记录')
  assert.deepEqual(snap.flow.materials, legacy.flow.materials)
  assert.deepEqual(snap.runs, legacy.runs)
  await p.getByPlaceholder('回复 AI，补充业务规则…').fill('跨版本草稿留存')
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
  assert.equal(await p.getByPlaceholder('回复 AI，补充业务规则…').inputValue(), '跨版本草稿留存')
  assert.equal(snap.templates.length, 3)
  const copy = await call('new', { template: tid, data: { name: '升级后的需求', root: data, goal: '' } })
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
  'PASS · v1.2 snapshot → current build → restart with old runs, conversations, draft, material, layout & template edits intact',
)
