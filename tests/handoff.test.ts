import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/main/store.ts'
import { Engine } from '../src/main/engine.ts'
import { createFlow, change, begin, settle, latest, node } from '../src/shared/workflow.ts'
import { blank, capture } from '../src/shared/templates.ts'
import { compose } from '../src/shared/prompts.ts'
import type { Workflow } from '../src/shared/types.ts'

const make = () => {
  const w = createFlow({ name: '小项目', agent: 'codex', root: 'C:/local', goal: '验证交接' }, blank())
  change(w, { type: 'stages', stages: [{ name: '输入', from: 0 }, { name: '检查' }] })
  for (const phase of [0, 1])
    change(w, { type: 'add', title: phase ? '评估' : '梳理', phase, prompt: '执行', mode: 'auto' })
  return w
}
function run(w: Workflow, index: number, text: string) {
  const id = w.steps[index].id
  begin(w, id, '仅在对话可见', 'r' + index)
  settle(w, id, 'r' + index, { text, status: 'success' })
}
const prompt = (w: Workflow, i: number) => compose(w, w.steps[i], '开始', () => '')
test('阶段资料只传给对应节点。连线可传产出、对话或仅控制顺序', () => {
  const w = make()
  const [a, b] = w.steps
  change(w, { type: 'material', phase: 0, name: '阶段资料', content: '局部依据' })
  assert.match(prompt(w, 0), /局部依据/)
  assert.doesNotMatch(prompt(w, 1), /局部依据/)
  run(w, 0, '交付快照')
  change(w, { type: 'connect', from: a.id, to: b.id })
  assert.match(prompt(w, 1), /交付快照/)
  assert.doesNotMatch(prompt(w, 1), /仅在对话可见/)
  change(w, { type: 'route', from: a.id, to: b.id, pass: 'history' })
  assert.match(prompt(w, 1), /仅在对话可见/)
  assert.equal(capture(w, '我的模板', '').steps[1].inputs?.[a.id], 'history')
  change(w, { type: 'route', from: a.id, to: b.id, pass: 'order' })
  assert.doesNotMatch(prompt(w, 1), /仅在对话可见|交付快照/)
  change(w, { type: 'connect', from: a.id, to: b.id, remove: true })
  run(w, 1, '独立确认')
  change(w, { type: 'material', phase: 0, name: '新资料', content: '补充' })
  assert.equal(a.status, 'idle')
  assert.equal(b.status, 'done')
})
test('跨工作流交接固定版本，不携带聊天、路径及写入授权，来源变更或删除后仍可读', () => {
  const db = new Store(':memory:'),
    e = new Engine(
      db,
      () => '',
      () => {},
    )
  try {
    const w = make(),
      t = make()
    run(w, 0, '快照 V1')
    run(t, 0, '已有')
    db.save(w)
    db.save(t)
    const args = { flow: w.id, id: w.steps[0].id, revision: latest(w.steps[0])!.id, target: t.id, phase: 1 }
    e.deliver(args)
    const r = db.get(t.id)
    assert.equal(r.materials.length, 1)
    assert.doesNotMatch(JSON.stringify(r.materials), /仅在对话可见|C:\/local/)
    assert.equal(r.steps[0].status, 'done')
    assert.match(prompt(r, 1), /快照 V1/)
    assert.doesNotMatch(prompt(r, 0), /快照 V1/)
    assert.throws(() => e.deliver(args), /已经交付/)
    assert.throws(() => e.deliver({ ...args, target: w.id, phase: 0 }), /上游|本阶段/)
    e.change(w.id, { type: 'reopen', id: w.steps[0].id })
    assert.throws(() => e.deliver({ ...args, phase: 0 }), /已确认|版本/)
    db.delete(w.id)
    assert.match(prompt(db.get(t.id), 1), /快照 V1/)
    assert.doesNotMatch(JSON.stringify(capture(r, '新模板', '')), /快照 V1/)
  } finally {
    db.close()
  }
})
test('协作由另一个节点的执行器回应，不推进该节点或覆盖产物。回复不自动加入下一轮', async () => {
  const db = new Store(':memory:', { fixtures: true }),
    e = new Engine(
      db,
      () => '',
      () => {},
    )
  try {
    const w = make()
    w.demo = true
    const [a, b] = w.steps
    run(w, 0, '仅交付这个产物')
    db.save(w)
    const rid = e.consult(w.id, a.id, b.id, '请从审查角度核对', true)
    assert.equal(db.meta(rid).status, 'running')
    await new Promise(r => setTimeout(r, 1350))
    const r = db.get(w.id)
    assert.equal(db.meta(rid).status, 'success')
    assert.equal(node(r, b.id).status, 'idle')
    assert.equal(node(r, a.id).status, 'done')
    assert.equal(node(r, a.id).revisions.length, 1)
    assert.match(db.detail(rid).prompt, /仅交付这个产物/)
    assert.doesNotMatch(db.detail(rid).prompt, /仅在对话可见/)
    assert.ok(r.exchanges?.[0].reply)
    assert.doesNotMatch(prompt(r, 1), /请从审查角度核对/)
  } finally {
    e.dispose()
    db.close()
  }
})
