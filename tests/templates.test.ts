import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  begin,
  change,
  checklist,
  createFlow,
  node,
  ready,
  settle,
  stagesOf,
} from '../src/shared/workflow.ts'
import { blank, fourSteps, capture, parseTemplate } from '../src/shared/templates.ts'
import { compose } from '../src/shared/prompts.ts'
import { Store } from '../src/main/store.ts'
import type { Workflow, Action } from '../src/shared/types.ts'
const p = { name: '内网项目', root: 'C:/private', goal: '项目专用目标', agent: 'codex' as const }
function add(w: Workflow, title: string, opts: Partial<Extract<Action, { type: 'add' }>> = {}) {
  change(w, { type: 'add', title, phase: 0, prompt: '按指令工作', ...opts })
  return w.steps.at(-1)!
}
function run(w: Workflow, id: string, text: string) {
  begin(w, id, '开始', 'run')
  settle(w, id, 'run', { status: 'success', text })
}
const approve = (w: Workflow, id: string, text?: string) => change(w, { type: 'approve', id, text })
test('空白图没有隐形前置，支持并行、汇合、人工录入和可写检查节点', () => {
  const w = createFlow(p, blank())
  assert.equal(w.steps.length, 0)
  assert.deepEqual(checklist(w), [])
  const a = add(w, '读取', { mode: 'auto' }),
    b = add(w, '会议', { kind: 'manual' })
  const x = add(w, '执行', { write: true, after: a.id, mode: 'check', agent: 'claude', model: 'sonnet' })
  change(w, { type: 'connect', from: b.id, to: x.id })
  assert.throws(() => change(w, { type: 'connect', from: x.id, to: b.id }), /循环/)
  run(w, a.id, '笔记 A')
  assert.throws(() => run(w, x.id, '跳过'), /前置/)
  approve(w, b.id, '笔记 B')
  assert.deepEqual(
    ready(w).map(n => n.id),
    [x.id],
  )
  const prompt = compose(w, x, '开始', () => '')
  assert.match(prompt, /笔记 A/)
  assert.match(prompt, /笔记 B/)
  assert.match(prompt, /TANDEM:PASS/)
  assert.throws(() => run(w, x.id, '通过'), /授权/)
  change(w, { type: 'write', allow: true })
  run(w, x.id, '事证不足')
  assert.equal(x.status, 'waiting')
  assert.throws(() => approve(w, x.id), /重跑/)
  run(w, x.id, '成功\n[TANDEM:PASS]')
  assert.equal(x.status, 'done')
})
test('阶段只是分组，重排或合并不改边、不丢对话，允许跨组反向依赖但拒绝有环', () => {
  const w = createFlow(p, blank())
  change(w, {
    type: 'stages',
    stages: [{ name: '开始', from: 0 }, ...['分析', '实现', '评估', '复盘'].map(name => ({ name }))],
  })
  const a = add(w, '先做', { phase: 4, mode: 'auto' })
  const b = add(w, '后做', { after: a.id })
  run(w, a.id, '已完成')
  assert.throws(() => change(w, { type: 'connect', from: b.id, to: a.id }), /循环/)
  change(w, {
    type: 'stages',
    stages: [
      { name: '归档', from: 4 },
      { name: '需求', from: 0 },
    ],
  })
  assert.deepEqual(stagesOf(w), ['归档', '需求'])
  assert.equal(a.phase, 0)
  assert.equal(b.phase, 1)
  assert.deepEqual(b.deps, [a.id])
  assert.equal(a.status, 'done')
  assert.equal(a.messages.length, 2)
  change(w, { type: 'remove', id: a.id })
  assert.deepEqual(b.deps, [])
  change(w, { type: 'remove', id: b.id })
  assert.equal(w.steps.length, 0)
})
test('保存为可复用的独立模板。保留配置、位置、执行器和模型，剔除运行数据及授权', () => {
  const w = createFlow(p, blank())
  const s = add(w, '审查', {
    agent: 'claude',
    model: 'sonnet',
    mode: 'auto',
    skill: 'code-review',
    write: true,
  })
  change(w, { type: 'material', name: '机密', content: 'private' })
  change(w, { type: 'layout', positions: { [s.id]: { x: 20, y: 19 } } })
  change(w, { type: 'write', allow: true })
  run(w, s.id, '不应带入新流程')
  const t = capture(w, '评审模板', '合入前复核')
  assert.doesNotMatch(
    JSON.stringify(t),
    /private|不应带入|项目专用目标|内网项目|机密|messages|writeAllowed|runId/,
  )
  const copy = createFlow(p, parseTemplate(JSON.parse(JSON.stringify(t))))
  assert.notEqual(copy.id, w.id)
  assert.equal(copy.steps[0].agent, 'claude')
  assert.equal(copy.steps[0].model, 'sonnet')
  assert.equal(copy.steps[0].skill, 'code-review')
  assert.equal(copy.steps[0].mode, 'auto')
  assert.equal(copy.steps[0].position?.y, 19)
  assert.equal(copy.steps[0].messages.length, 0)
  assert.equal(copy.steps[0].status, 'idle')
  assert.equal(copy.writeAllowed, false)
  assert.equal(copy.auto, false)
  copy.steps[0].title = '改动副本'
  assert.equal(t.steps[0].title, '审查')
  assert.equal(s.title, '审查')
})
test('四步法的所有原始节点和连线都可改动，签署、拆分和验收仅依赖上游', () => {
  const w = createFlow(p)
  change(w, { type: 'connect', from: 'meeting', to: 'ask', remove: true })
  change(w, { type: 'remove', id: 'read' })
  assert.deepEqual(node(w, 'ask').deps, ['repository'])
  change(w, { type: 'remove', id: 'repository' })
  assert.deepEqual(node(w, 'ask').deps, [])
  approve(w, 'meeting', '这个不再是提问依据')
  assert.doesNotMatch(
    compose(w, node(w, 'ask'), '开始', () => ''),
    /这个不再是提问依据/,
  )
  for (const id of ['ask', 'challenge', 'spec', 'sign', 'verify']) change(w, { type: 'remove', id })
  change(w, { type: 'connect', from: 'plan', to: 'accept' })
  change(w, {
    type: 'plan',
    tickets: [
      { id: 'X', strategy: 'implementation', title: '开发', brief: '说明', criteria: ['通过'], after: [] },
    ],
  })
  assert.deepEqual(node(w, 'accept').deps, ['X-review'])
  const t = capture(w, '精简版', '')
  assert.deepEqual(t.steps.find(n => n.id === 'accept')?.deps, ['plan'])
  assert.equal(t.steps.length, 3)
  assert.doesNotMatch(JSON.stringify(t), /X-review|说明/)
  assert.equal(fourSteps().steps.length, 10)
  assert.deepEqual(node(createFlow(p), 'ask').deps, ['read', 'meeting', 'repository'])
})
test('拒绝未知字段、引用错误、重复、无效阶段和环。模板删除不影响已有工作流', () => {
  const item = fourSteps()
  for (const bad of [
    { ...item, root: 'C:/bad' },
    { ...item, steps: [...item.steps, item.steps[0]] },
    { ...item, steps: [{ ...item.steps[0], deps: ['no-such'] }] },
    { ...item, steps: [{ ...item.steps[0], phase: 9 }] },
    { ...item, steps: [{ ...item.steps[0], deps: ['read'] }] },
    { ...item, steps: [{ ...item.steps[0], messages: [] }] },
  ])
    assert.throws(() => parseTemplate(bad))
  const db = new Store(':memory:')
  try {
    const id = db.saveTemplate(item)
    const w = createFlow(p, db.template(id))
    db.save(w)
    assert.equal(db.templates().length, 1)
    db.deleteTemplate(id)
    assert.throws(() => db.template(id))
    assert.equal(db.get(w.id).steps.length, 10)
  } finally {
    db.close()
  }
})
