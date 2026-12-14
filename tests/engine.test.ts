import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Store } from '../src/main/store.ts'
import { example } from '../src/main/example.ts'
import { Engine } from '../src/main/engine.ts'
import { node, checklist, output } from '../src/shared/workflow.ts'
import { parsePlan } from '../src/shared/tickets.ts'
import type { Skill } from '../src/shared/types.ts'
const guide = (skill: Skill) => readFileSync('resources/matt/' + skill + '/SKILL.md', 'utf8')
async function idle(engine: Engine) {
  const limit = Date.now() + 17000
  while (engine.busy && Date.now() < limit) await new Promise(done => setTimeout(done, 20))
  assert.equal(engine.busy, false)
}
test('完整演练从两轮对话、签署、任务拆分直到人工验收；每个自动步骤保留真实输入与结束事件', async () => {
  const db = new Store(':memory:', { fixtures: true })
  const e = new Engine(db, guide, () => {})
  const flow = example(db, guide).id
  const state = () => db.get(flow)
  const gate = (id: string) => e.change(flow, { type: 'approve', id })
  const run = (id: string, user = '') => e.run(flow, id, user)
  const next = async () => {
    e.change(flow, { type: 'auto', enabled: true })
    await idle(e)
  }
  run('ask', '改后重新提交')
  await idle(e)
  gate('ask')
  assert.throws(() => run('challenge'), /反问/)
  run('challenge', '旧版通过了呢？')
  await idle(e)
  gate('challenge')
  await next()
  assert.equal(node(state(), 'spec').status, 'waiting')
  gate('spec')
  gate('sign')
  await next()
  const tickets = parsePlan(output(node(state(), 'plan')))
  e.change(flow, { type: 'plan', tickets })
  await next()
  assert.equal(node(state(), 'verify').status, 'done')
  assert.equal(node(state(), 'accept').status, 'idle')
  for (const c of checklist(state())) e.change(flow, { type: 'check', key: c.key, value: true })
  gate('accept')
  assert.equal(db.list()[0].done, db.list()[0].total)
  for (const r of db.runs(flow)) {
    assert.ok(db.detail(r.id).prompt.includes('报销'))
    assert.ok(db.detail(r.id).events.length >= 2)
    assert.equal(r.status, 'success')
  }
  db.close()
})
