import { test } from 'node:test'
import assert from 'node:assert/strict'
import { change, createFlow, node, ready, begin, settle, finishMerge } from '../src/shared/workflow.ts'
import { blank, capture } from '../src/shared/templates.ts'
import { waves, validateCoverage, collisions } from '../src/shared/tickets.ts'
import type { Ticket } from '../src/shared/types.ts'
const tasks: Ticket[] = [
  {
    id: 'A',
    title: '实施接口',
    brief: '参数校验',
    criteria: ['拒绝空值'],
    after: [],
    strategy: 'implementation',
    covers: [1],
    files: ['src/api.ts'],
  },
  {
    id: 'B',
    strategy: 'implementation',
    title: '表结构',
    brief: '扩展字段',
    criteria: ['保留旧数据'],
    after: [],
    covers: [2],
    files: ['src/sql.ts'],
  },
  {
    id: 'C',
    title: '兼容性调研',
    brief: '识别老数据',
    criteria: ['列出风险'],
    after: ['B'],
    strategy: 'research',
    files: ['src/sql.ts'],
  },
  {
    id: 'D',
    title: '联调',
    brief: '验证读写',
    criteria: ['新旧兼容'],
    after: ['A', 'C'],
    strategy: 'validation',
  },
]
const build = () => {
  const w = createFlow({ root: 'C:/local', name: '动态', agent: 'codex', goal: '' }, blank())
  change(w, { type: 'add', phase: 0, kind: 'plan', prompt: '', title: '开始实施' })
  const children = ['运行回归', '准备交付'].map(title => {
    change(w, { type: 'add', title, phase: 0, prompt: '核对', after: 'plan' })
    return w.steps.at(-1)!
  })
  return { w, children }
}
test('同一模板根据任务动态展开，按真实依赖汇合多个下游', () => {
  const { w, children } = build()
  assert.deepEqual(
    waves(tasks).map(batch => batch.map(t => t.id)),
    [['A', 'B'], ['C'], ['D']],
  )
  assert.deepEqual(collisions(tasks), [])
  assert.ok(collisions([tasks[0], { ...tasks[1], files: ['src/api.ts'] }]).length)
  assert.throws(() => validateCoverage(tasks, 3), /3/)
  validateCoverage(tasks, 2)
  change(w, { type: 'plan', tickets: tasks, isolated: true })
  assert.deepEqual(
    ready(w).map(n => n.id),
    ['A-test', 'B-test'],
  )
  assert.equal(node(w, 'A-test').space, node(w, 'A-merge').space)
  assert.notEqual(node(w, 'A-test').space, node(w, 'B-test').space)
  assert.deepEqual(node(w, 'C-research').deps, ['B-merge'])
  assert.deepEqual(node(w, 'D-verify').deps, ['A-merge', 'C-review'])
  assert.deepEqual(
    children.map(n => n.deps),
    [['D-verify'], ['D-verify']],
  )
  const template = capture(w, '动态实施', '')
  assert.equal(template.steps.length, 3)
  assert.deepEqual(template.steps[1].deps, ['plan'])
  assert.doesNotMatch(JSON.stringify(template), /src\/sql|D-verify|实施接口/)
})
test('检查未通过时不推进，生成的隔离分支不能绕过合入节点', () => {
  const { w, children } = build()
  change(w, { type: 'plan', tickets: [tasks[0]], isolated: true })
  change(w, { type: 'write', allow: true })
  for (const id of ['A-test', 'A-build', 'A-review']) {
    begin(w, id, '检查', id)
    settle(w, id, id, { text: '证据\n[TANDEM:PASS]', status: 'success' })
  }
  assert.throws(() => change(w, { type: 'approve', id: 'A-merge', text: '跳过' }), /合入/)
  assert.throws(
    () => change(w, { type: 'connect', from: 'A-merge', to: children[0].id, remove: true }),
    /计划|合入/,
  )
  assert.throws(() => change(w, { type: 'remove', id: 'A-merge' }), /计划|合入/)
  assert.deepEqual(
    ready(w).map(n => n.id),
    ['A-merge'],
  )
})
test('Agent 自动返修只在授权的隔离任务中触发，重复 CHANGES 到上限即转人工，BLOCKED 不返修', () => {
  const { w } = build()
  change(w, { type: 'plan', tickets: tasks.slice(0, 2), isolated: true, reworkLimit: 1 })
  change(w, { type: 'write', allow: true })
  const go = (id: string, verdict: string) => {
    const rid = crypto.randomUUID()
    begin(w, id, '检查', rid)
    settle(w, id, rid, { status: 'success', text: '金额为零也要拒绝\n[TANDEM:' + verdict + ']' })
  }
  change(w, { type: 'auto', enabled: true })
  for (const id of ['A-test', 'A-build', 'B-test', 'B-build']) go(id, 'PASS')
  go('A-review', 'CHANGES')
  assert.equal(w.auto, true)
  assert.equal(node(w, 'A-build').status, 'idle')
  assert.match(node(w, 'A-build').feedback || '', /金额为零/)
  assert.equal(node(w, 'B-build').status, 'done')
  assert.equal(w.exchanges?.length, 1)
  go('A-build', 'PASS')
  go('A-review', 'CHANGES')
  assert.equal(w.auto, false)
  assert.equal(node(w, 'A-review').status, 'waiting')
  assert.equal(w.exchanges?.length, 1)
  change(w, { type: 'auto', enabled: true })
  go('B-review', 'BLOCKED')
  assert.equal(w.auto, false)
  assert.equal(node(w, 'B-review').status, 'waiting')
  assert.equal(node(w, 'B-build').status, 'done')
})
test('裸 PASS 或没有要求的工具记录都不能通过，不能手工写状态绕过复核', () => {
  const { w } = build()
  change(w, { type: 'plan', tickets: [tasks[0]], requireToolTrace: true })
  change(w, { type: 'write', allow: true })
  const act = (text: string, results = 0) => {
    const id = crypto.randomUUID()
    begin(w, 'A-test', '执行', id)
    settle(w, 'A-test', id, { status: 'success', text }, { tools: 1, changes: 2, results, commands: results })
    return node(w, 'A-test')
  }
  const report = '执行了测试，得到预期失败\n[TANDEM:PASS]'
  change(w, { type: 'auto', enabled: true })
  assert.match(act(report).proofIssue || '', /未收到/)
  assert.equal(w.auto, false)
  assert.throws(() => change(w, { type: 'approve', id: 'A-test' }), /重跑/)
  assert.equal(act('[TANDEM:PASS]', 1).status, 'waiting')
  assert.equal(act(report, 1).status, 'done')
  change(w, { type: 'add', phase: 0, kind: 'custom', mode: 'check', title: '额外校验', prompt: '测试' })
  assert.throws(() => change(w, { type: 'save', id: w.steps.at(-1)!.id, text: report }), /手动/)
})
test('已合入项不能直接重新打开，退回实现后新建副本并清理旧审查依据', () => {
  const { w, children } = build()
  change(w, { type: 'plan', tickets: [tasks[0]], isolated: true })
  change(w, { type: 'write', allow: true })
  for (const id of ['A-test', 'A-build', 'A-review']) {
    begin(w, id, '检查', id)
    settle(w, id, id, { text: '证据\n[TANDEM:PASS]', status: 'success' })
  }
  const prev = node(w, 'A-merge').space
  node(w, 'A-review').reviewed = 'old'
  finishMerge(w, 'A-merge', ['file.ts'])
  assert.throws(() => change(w, { type: 'reopen', id: 'A-merge' }), /合入/)
  assert.throws(
    () => change(w, { type: 'feedback', id: children[0].id, target: 'A-merge', text: '重做' }),
    /合入/,
  )
  change(w, { type: 'feedback', id: children[0].id, target: 'A-build', text: '兼容问题' })
  assert.notEqual(node(w, 'A-build').space, prev)
  assert.equal(node(w, 'A-review').reviewed, undefined)
  assert.equal(node(w, 'A-merge').status, 'idle')
  assert.deepEqual(
    ready(w).map(s => s.id),
    ['A-build'],
  )
})
test('计划提交也要核对 Spec 条款，绕开界面同样不能漏项', () => {
  const w = createFlow({ name: '交付', agent: 'codex', root: 'C:/local', goal: '' }, blank())
  change(w, { type: 'add', phase: 0, kind: 'spec', title: '规格', prompt: '' })
  change(w, { type: 'save', id: 'spec', text: '- [ ] 第一项\n- [ ] 第二项' })
  change(w, { type: 'approve', id: 'spec' })
  change(w, { type: 'add', phase: 0, kind: 'plan', title: '实施', prompt: '', after: 'spec' })
  assert.throws(() => change(w, { type: 'plan', tickets: [{ ...tasks[0], covers: undefined }] }), /#1.*#2/)
  assert.throws(() => change(w, { type: 'plan', tickets: [tasks[0]] }), /#2/)
  change(w, { type: 'plan', tickets: tasks.slice(0, 2) })
  assert.equal(w.tickets.length, 2)
})
test('角色分工优先于单项任务，配置可以复用，当前项目的逐节点替换不进入模板', () => {
  const { w } = build()
  const task = { ...tasks[0], agent: 'codex' as const, model: 'test-model' }
  change(w, {
    type: 'plan',
    tickets: [task],
    roles: { build: { agent: 'claude', model: 'sonnet' }, review: { agent: 'dsh' } },
    isolated: true,
  })
  assert.equal(node(w, 'A-test').model, 'test-model')
  assert.equal(node(w, 'A-build').model, 'sonnet')
  assert.equal(node(w, 'A-review').agent, 'dsh')
  assert.equal(node(w, 'A-review').model, '')
  assert.equal(node(w, 'A-merge').agent, undefined)
  change(w, { type: 'assign', id: 'A-build', agent: 'codex', model: 'one-project' })
  const template = capture(w, '角色预设', '')
  assert.doesNotMatch(JSON.stringify(template), /one-project|test-model|src\/api/)
  const next = createFlow({ root: 'C:/local', agent: 'codex', goal: '', name: '下个任务' }, template)
  change(next, { type: 'plan', tickets: [tasks[1]] })
  assert.equal(node(next, 'B-build').agent, 'claude')
  assert.equal(node(next, 'B-build').model, 'sonnet')
  assert.equal(node(next, 'B-review').agent, 'dsh')
})
test('有冲突时只重做受影响的分支，另一项已合入的结果和证据都保留', () => {
  const { w } = build()
  change(w, { type: 'plan', tickets: tasks.slice(0, 2), isolated: true })
  change(w, { type: 'write', allow: true })
  for (const prefix of ['A', 'B']) {
    for (const part of ['test', 'build', 'review']) {
      const id = prefix + '-' + part
      begin(w, id, '校验', id)
      settle(w, id, id, { text: '已核对\n[TANDEM:PASS]', status: 'success' })
    }
  }
  finishMerge(w, 'A-merge', ['api.ts'])
  const before = structuredClone(node(w, 'A-merge'))
  const prev = node(w, 'B-build').space
  assert.throws(() => change(w, { type: 'refreshSpace', id: 'A-merge' }), /待合入/)
  change(w, { type: 'refreshSpace', id: 'B-merge' })
  assert.equal(w.writeAllowed, false)
  assert.equal(node(w, 'B-build').stale, true)
  assert.notEqual(node(w, 'B-build').space, prev)
  assert.equal(node(w, 'B-build').space, node(w, 'B-test').space)
  assert.deepEqual(node(w, 'A-merge'), before)
  assert.deepEqual(
    ready(w).map(n => n.id),
    ['B-test'],
  )
})
