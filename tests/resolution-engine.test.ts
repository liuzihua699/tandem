import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, copyFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Store } from '../src/main/store.ts'
import { Engine } from '../src/main/engine.ts'
import { node } from '../src/shared/workflow.ts'
import { blankId } from '../src/shared/templates.ts'

const pass = '调拨成功，重试没有重复扣减\nTANDEM_REPORT {"kind":"done"}\n[TANDEM:PASS]'
const wait = (kind: string, source?: string) =>
  '已检查入口调用\nTANDEM_REPORT ' +
  JSON.stringify({ kind, summary: '重复扣减', impact: '库存不准确', next: '查去重依据', source }) +
  '\n[TANDEM:BLOCKED]'

function fixture(
  t: TestContext,
  options: { initial?: string; retry?: string; fail?: boolean; autoResolve?: boolean } = {},
) {
  const work = resolve('.local')
  mkdirSync(work, { recursive: true })
  const root = mkdtempSync(join(work, 'tandem-fixture-resolution-'))
  const db = new Store(':memory:')
  const engine = new Engine(
    db,
    () => '',
    () => {},
  )
  t.after(() => {
    engine.dispose()
    db.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const executable = join(root, process.platform === 'win32' ? 'fixture.cmd' : 'fixture')
  copyFileSync('tools/fixtures/resolution.cjs', join(root, 'resolution.cjs'))
  writeFileSync(
    executable,
    process.platform === 'win32'
      ? '@echo off\r\n"' + process.execPath + '" "%~dp0resolution.cjs" %*\r\n'
      : '#!/bin/sh\nexec "' + process.execPath + '" "' + join(root, 'resolution.cjs') + '" "$@"\n',
    { mode: 0o755 },
  )
  const config = db.settings
  config.agents.codex = { host: 'native', distro: '', executable, model: 'fixture-model' }
  engine.settings(config)
  const { id } = engine.create(
    { name: '调拨', root, goal: '调拨系统', autoResolve: options.autoResolve },
    [],
    blankId,
  )
  const step = 'A-build'
  engine.change(id, { type: 'add', phase: 0, title: '拆分', kind: 'plan', prompt: '' })
  engine.change(id, {
    type: 'plan',
    tickets: [{ id: 'A', title: '库存扣减', brief: '去重', criteria: ['仅扣一次'], after: [] }],
  })
  engine.change(id, { type: 'write', allow: true })
  const set = (data: unknown) => writeFileSync(join(root, '.test-workspace'), JSON.stringify(data))
  set({
    default: {
      initial: options.initial ?? wait('technical'),
      retry: options.retry ?? pass,
      fail: options.fail,
    },
  })
  const idle = async () => {
    const limit = Date.now() + 16000
    while (engine.busy && Date.now() < limit) await new Promise(done => setTimeout(done, 25))
    assert.equal(engine.busy, false)
    return node(db.get(id), step)
  }
  return { id, step, engine, db, idle, set, run: (text = '') => engine.run(id, step, text) }
}

test('单击执行遇到技术阻塞后，原节点仅自动补做一次，单独记费并保留实际证据', async t => {
  const { id, db, idle, run } = fixture(t)
  const runId = run()
  const s = await idle()
  assert.equal(s.status, 'done', s.lastError)
  assert.equal(db.get(id).auto, false)
  const runs = db.runs(id)
  assert.equal(runs.length, 2)
  const second = runs.find(r => r.id !== runId)!
  assert.equal(second.followUpOf, runId)
  assert.equal(second.model, 'fixture-model')
  assert.match(db.detail(second.id).prompt, /查去重依据/)
  assert.equal(s.messages.filter(m => m.role === 'human').length, 1)
  assert.equal(s.revisions.length, 2)
})

test('自动排查不会递归，不会把仍失败的检查改成通过，不自动启动下游', async t => {
  const { id, db, idle, run, engine } = fixture(t, { retry: wait('technical') })
  engine.change(id, { type: 'auto', enabled: true })
  assert.equal((await idle()).status, 'waiting')
  assert.equal(db.get(id).auto, false)
  assert.equal(db.runs(id).length, 2)
  run('解释一下')
  await idle()
  assert.equal(db.runs(id).length, 3)
})
test('需要业务决定、授权、环境、缺少明确分类或执行器失败时不自动重跑', async t => {
  for (const initial of [
    wait('business'),
    wait('permission'),
    wait('environment'),
    '没有环境\n[TANDEM:BLOCKED]',
    '说明不完整',
    '失败',
  ]) {
    const { id, db, idle, run } = fixture(t, { initial, fail: initial === '失败' })
    run()
    const current = await idle()
    assert.equal(current.status, initial === '失败' ? 'error' : 'waiting')
    assert.equal(db.runs(id).length, 1)
  }
})
test('显式暂停、撤回写入、停止、关闭自动排查、旧需求或仅补充指令时均不追加执行', async t => {
  for (const action of ['pause', 'revoke', 'stop', 'off', 'legacy', 'message']) {
    const { id, db, idle, run, engine } = fixture(t, { autoResolve: action !== 'off' })
    if (action === 'legacy') {
      const w = db.get(id)
      delete w.autoResolve
      db.save(w)
    }
    run(action === 'message' ? '帮我解释原因' : '')
    if (action === 'pause') engine.change(id, { type: 'auto', enabled: false })
    if (action === 'revoke') {
      engine.change(id, { type: 'write', allow: false })
      engine.change(id, { type: 'write', allow: true })
    }
    if (action === 'stop') engine.stop(id)
    assert.equal((await idle()).status, action === 'stop' ? 'cancelled' : 'waiting', action)
    assert.equal(db.runs(id).length, 1, action)
  }
})
test('自动运行时技术问题仅挡住依赖项，独立节点可以完成，来回切换不会无限重试', async t => {
  const { id, db, idle, engine, set } = fixture(t)
  engine.change(id, { type: 'reopen', id: 'plan' })
  engine.change(id, {
    type: 'plan',
    tickets: [
      { id: 'A', title: '库存扣减', brief: '扣减', criteria: ['扣减成功'], after: [] },
      { id: 'B', title: '调拨入库', brief: '入库', criteria: ['入库成功'], after: ['A'] },
      { id: 'C', title: '库存列表', brief: '库存', criteria: ['可查询'], after: [] },
    ],
  })
  engine.change(id, { type: 'write', allow: true })
  const a = node(db.get(id), 'A-build')
  set({ [a.title]: { initial: wait('technical') }, default: { initial: pass } })
  engine.change(id, { type: 'auto', enabled: true })
  assert.equal((await idle()).status, 'waiting')
  const w = db.get(id)
  assert.equal(node(w, 'C-build').status, 'done')
  assert.equal(node(w, 'B-build').status, 'idle')
  assert.equal(w.auto, false)
  engine.change(id, { type: 'auto', enabled: true })
  await idle()
  assert.equal(db.runs(id).length, 3)
})

test('只读协作只发送明确问题给已交付的可见上游，答复交回原 Bot 一次，不传对话', async t => {
  const { id, db, idle, engine, set } = fixture(t)
  engine.change(id, { type: 'reopen', id: 'plan' })
  engine.change(id, { type: 'project', name: '调拨', goal: '调拨系统', autoResolve: true, autoConsult: true })
  engine.change(id, {
    type: 'plan',
    tickets: [
      { id: 'A', title: '库存扣减', brief: '扣减', criteria: ['扣减成功'], after: [] },
      { id: 'B', title: '调拨入库', brief: '入库', criteria: ['入库成功'], after: ['A'] },
    ],
  })
  engine.change(id, { type: 'write', allow: true })
  const a = node(db.get(id), 'A-build')
  engine.run(id, a.id, '私密会话甲')
  await idle()
  set({ default: { initial: pass } })
  engine.run(id, a.id, '请继续处理')
  await idle()
  const b = node(db.get(id), 'B-build')
  set({
    ['协作 · ' + a.title]: { initial: '上游已经按单号去重', readOnly: true },
    default: { initial: wait('upstream', a.id), retry: pass },
  })
  const first = engine.run(id, b.id, '')
  await idle()
  const w = db.get(id)
  const exchange = w.exchanges?.at(-1)
  assert.equal(exchange?.to, a.id)
  assert.equal(exchange?.from, b.id)
  assert.equal(exchange?.status, 'success')
  assert.equal(exchange?.followUpOf, first)
  assert.doesNotMatch(db.detail(exchange!.id).prompt, /私密会话甲|已检查入口调用/)
  const second = db.runs(id).find(r => r.followUpOf === first)
  assert.ok(second)
  assert.match(db.detail(second.id).prompt, /上游已经按单号去重/)
  assert.equal(node(w, b.id).status, 'done')
  assert.equal(w.exchanges?.length, 1)
  assert.equal(node(w, a.id).revisions.length, 2)
})
test('上游协作默认关闭，不能用任意节点名触发协作', async t => {
  const { id, db, idle, engine, run } = fixture(t, { initial: wait('upstream', 'missing') })
  assert.ok(!db.get(id).autoConsult)
  engine.change(id, { type: 'project', name: '调拨', goal: '调拨系统', autoResolve: true, autoConsult: true })
  run()
  await idle()
  assert.equal(db.get(id).exchanges?.length ?? 0, 0)
  assert.equal(db.runs(id).length, 2)
})

test('排查后缺少要求的工具记录时保留证据问题，不重复扣费或放行', async t => {
  const { id, db, engine, idle } = fixture(t)
  const w = db.get(id)
  w.requireToolTrace = true
  db.save(w)
  engine.change(id, { type: 'auto', enabled: true })
  const current = await idle()
  assert.equal(current.status, 'waiting')
  assert.match(current.proofIssue!, /未收到.*工具结果/)
  assert.equal(db.runs(id).length, 2)
  assert.equal(db.get(id).auto, false)
})
test('只读咨询过程中暂停后只保留答复，不启动新的写入', async t => {
  const { id, db, engine, idle, set } = fixture(t)
  engine.change(id, { type: 'reopen', id: 'plan' })
  engine.change(id, { type: 'project', name: '调拨', goal: '调拨系统', autoConsult: true })
  engine.change(id, {
    type: 'plan',
    tickets: [
      { id: 'A', title: '库存扣减', brief: '扣减', criteria: ['成功'], after: [] },
      { id: 'B', title: '调拨入库', brief: '入库', criteria: ['成功'], after: ['A'] },
    ],
  })
  engine.change(id, { type: 'write', allow: true })
  const a = node(db.get(id), 'A-build')
  const b = node(db.get(id), 'B-build')
  set({
    [a.title]: { initial: pass },
    [b.title]: { initial: wait('upstream', a.id), retry: pass },
    ['协作 · ' + a.title]: { initial: '上游使用业务单号', readOnly: true },
  })
  let paused = false
  engine.notify = event => {
    if (!paused && event.kind === 'refresh' && db.get(id).exchanges?.some(q => q.status === 'running')) {
      paused = true
      engine.change(id, { type: 'auto', enabled: false })
    }
  }
  engine.change(id, { type: 'auto', enabled: true })
  await idle()
  assert.ok(paused)
  assert.equal(db.get(id).auto, false)
  assert.equal(db.runs(id).length, 3)
  assert.equal(db.get(id).exchanges?.at(-1)?.reply, '上游使用业务单号')
  assert.equal(node(db.get(id), b.id).status, 'waiting')
})

test('对话后显式求证绑定当前产出版本，撤权或版本变化时拒绝，原节点不空跑', async t => {
  const { id, db, engine, idle, set } = fixture(t)
  engine.change(id, { type: 'reopen', id: 'plan' })
  engine.change(id, { type: 'project', name: '调拨', goal: '调拨系统', autoConsult: true })
  engine.change(id, {
    type: 'plan',
    tickets: [
      { id: 'A', title: '库存扣减', brief: '扣减', criteria: ['成功'], after: [] },
      { id: 'B', title: '调拨入库', brief: '入库', criteria: ['成功'], after: ['A'] },
    ],
  })
  engine.change(id, { type: 'write', allow: true })
  const a = node(db.get(id), 'A-build')
  const b = node(db.get(id), 'B-build')
  set({
    [a.title]: { initial: pass },
    [b.title]: { initial: wait('upstream', a.id), retry: pass },
    ['协作 · ' + a.title]: { initial: '核对调拨编号', readOnly: true },
  })
  engine.run(id, a.id, '')
  await idle()
  const from = engine.run(id, b.id, '请根据补充的规则核对')
  await idle()
  assert.equal(db.runs(id).length, 2)
  const rev = node(db.get(id), b.id).revisions.at(-1)!.id
  assert.throws(() => engine.run(id, b.id, '', 'old'), /版本/)
  engine.change(id, { type: 'write', allow: false })
  assert.throws(() => engine.run(id, b.id, '', rev), /授权/)
  engine.change(id, { type: 'write', allow: true })
  const consult = engine.run(id, b.id, '', rev)
  await idle()
  assert.equal(db.runs(id).length, 4)
  assert.equal(db.get(id).exchanges?.at(-1)?.id, consult)
  assert.equal(db.get(id).exchanges?.at(-1)?.followUpOf, from)
  assert.equal(node(db.get(id), b.id).status, 'done')
  assert.throws(() => engine.run(id, b.id, '', rev), /版本/)
})
