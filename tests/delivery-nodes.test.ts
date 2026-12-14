import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Ticket, Workflow } from '../src/shared/types.ts'
import { change, createFlow, node, ready, begin, settle, summary } from '../src/shared/workflow.ts'
import { compose, directions } from '../src/shared/prompts.ts'
import { blank, capture } from '../src/shared/templates.ts'
import { pipeline, stepCount, parsePlan, proposal, taskIssue } from '../src/shared/tickets.ts'
import {
  taskGraph,
  visibleSteps,
  workTitle,
  projectGraph,
  bundleCandidates,
} from '../src/shared/task-graph.ts'

function flow() {
  const w = createFlow({ name: '调拨', root: 'C:/local', goal: '按仓库调拨' }, blank())
  change(w, { type: 'add', phase: 0, title: '开始实施', kind: 'plan', prompt: '' })
  change(w, { type: 'add', phase: 0, title: '交付验证', after: 'plan', prompt: '' })
  return w
}
const t = (id: string, title: string, after: string[] = [], strategy?: Ticket['strategy']): Ticket => ({
  id,
  title,
  brief: '只处理' + title,
  criteria: ['重复请求不新增'],
  after,
  strategy,
  files: [id + '.ts'],
})
const parts = [t('A', '调拨申请接口'), t('B', '库存流水表'), t('C', '可用库存扣减', ['A', 'B'])]
function complete(w: Workflow, id: string, verdict = 'PASS') {
  begin(w, id, '开始', id)
  settle(w, id, id, { status: 'success', text: '检查凭证 ' + id + '\n[TANDEM:' + verdict + ']' })
}
test('横向计划默认一项一个执行节点，真实依赖汇合，写入授权及失败拦截有效', () => {
  const w = flow()
  change(w, { type: 'plan', tickets: parts })
  assert.deepEqual(
    w.steps.filter(s => s.ticket).map(s => [s.id, s.title]),
    parts.map(t => [t.id + '-build', t.title]),
  )
  assert.deepEqual(
    ready(w).map(s => s.id),
    ['A-build', 'B-build'],
  )
  assert.deepEqual(node(w, 'C-build').deps, ['A-build', 'B-build'])
  assert.deepEqual(w.steps.at(-1)!.deps, ['C-build'])
  assert.throws(() => complete(w, 'A-build'), /授权/)
  change(w, { type: 'write', allow: true })
  complete(w, 'A-build')
  complete(w, 'B-build', 'BLOCKED')
  assert.equal(
    ready(w).some(s => s.ticket === 'C'),
    false,
  )
  complete(w, 'B-build')
  assert.deepEqual(
    ready(w).map(s => s.id),
    ['C-build'],
  )
  assert.equal(capture(w, '并行任务', '').steps.length, 2)
  assert.match(
    compose(w, node(w, 'C-build'), '', () => ''),
    /回归测试/,
  )
  assert.equal(summary(w).current, '可用库存扣减')
})
test('可选独立审查，隔离副本必须经过审查、人工合入，保留审查退回及重新准备副本', () => {
  const d = t('A', '新增调拨单', [], 'delivery')
  assert.deepEqual(pipeline(d), ['build'])
  assert.deepEqual(pipeline({ ...d, strategy: 'reviewed' }), ['build', 'review'])
  assert.deepEqual(pipeline(d, true), ['build', 'review', 'merge'])
  assert.deepEqual(pipeline({ ...d, strategy: 'implementation' }), ['test', 'build', 'review'])
  const w = flow()
  change(w, { type: 'plan', tickets: [d], isolated: true, reworkLimit: 1 })
  change(w, { type: 'write', allow: true })
  w.auto = true
  const space = node(w, 'A-build').space
  complete(w, 'A-build')
  complete(w, 'A-review', 'CHANGES')
  assert.equal(node(w, 'A-build').space, space)
  assert.equal(node(w, 'A-build').status, 'idle')
  complete(w, 'A-build')
  complete(w, 'A-review')
  assert.deepEqual(
    ready(w).map(s => s.id),
    ['A-merge'],
  )
  change(w, { type: 'refreshSpace', id: 'A-merge' })
  assert.notEqual(node(w, 'A-build').space, space)
  assert.equal(node(w, 'A-build').space, node(w, 'A-review').space)
  assert.deepEqual(
    ready(w).map(s => s.id),
    ['A-build'],
  )
})
test('旧计划 3 个调研、14 项开发、2 项验证合计 50 步，开发画布只显示 14 项，保留前置复核', () => {
  const w = flow()
  const tasks = [
    ...[1, 2, 3].map(n => t('R' + n, '核对约束 ' + n, [], 'research')),
    ...Array.from({ length: 14 }, (_, i) =>
      t('T' + (i + 1), '交付 ' + (i + 1), i ? ['T' + i] : ['R1', 'R2', 'R3'], 'implementation'),
    ),
    t('V1', '前端联调', ['T14'], 'validation'),
    t('V2', '数据核验', ['T14'], 'validation'),
  ]
  change(w, { type: 'plan', tickets: tasks })
  complete(w, 'R1-research')
  complete(w, 'R2-research')
  complete(w, 'R1-review', 'CHANGES')
  const source = JSON.stringify(w)
  const graph = taskGraph(w)
  const map = projectGraph(w, true).filter(r => r.item)
  assert.equal(map.length, 14)
  assert.deepEqual(map[1].deps, ['T1-test'])
  assert.equal(projectGraph(w).filter(r => r.item).length, 19)
  assert.equal(graph.tasks.length, 14)
  assert.equal(graph.support.length, 5)
  assert.equal(graph.support[0].current.id, 'R1-review')
  assert.equal(graph.tasks[0].current.id, 'T1-test')
  assert.equal(graph.tasks[0].members.length, 3)
  assert.deepEqual(graph.tasks[1].after, ['T1'])
  assert.equal(workTitle(w, node(w, 'T1-test')), '交付 1')
  assert.equal(visibleSteps(w).length, 21)
  assert.equal(summary(w).total, 21)
  assert.equal(JSON.stringify(w), source)
  assert.equal(stepCount(w.tickets), 50)
  assert.throws(() => complete(w, 'T1-test'), /前置/)
})
test('新方案不自动继承 Agent 自选模型，不把只读工作悄悄变成可写任务', () => {
  const raw = JSON.stringify({
    tickets: [
      { ...parts[0], agent: 'claude', model: 'x', strategy: 'implementation' },
      t('R', '检查范围', [], 'research'),
    ],
  })
  const a = proposal(raw)
  assert.equal(a[0].strategy, 'delivery')
  assert.equal(a[0].model, undefined)
  assert.equal(a[0].agent, undefined)
  assert.equal(a[1].strategy, 'research')
  assert.match(taskIssue(a), /调研/)
  for (const title of [
    '编写测试用例',
    '调研与分析',
    '调研分析：对账接口',
    '编写订单导入单元测试',
    '订单模块代码审查',
    '调研和分析',
    '独立验证 - 支付模块',
  ])
    assert.match(taskIssue([t('X', title)]), /交付/, title)
  assert.equal(taskIssue([t('X', '测试报告导出接口')]), '')
  assert.equal(parsePlan(raw)[0].strategy, 'implementation')
  assert.match(directions.plan, /横向/)
  assert.doesNotMatch(directions.plan, /strategy":"research/)
})

test('一项任务只传自己的要求与直接上游，验收仍能核对全计划', () => {
  const w = flow()
  change(w, { type: 'plan', tickets: parts })
  const context = compose(
    w,
    node(w, 'A-build'),
    '',
    () => '<vertical-slice-rules>bad guide</vertical-slice-rules>',
  )
  assert.ok(context.includes('调拨申请接口'))
  assert.ok(!context.includes('库存流水表'))
  assert.ok(!context.includes('可用库存扣减'))
  change(w, { type: 'write', allow: true })
  complete(w, 'A-build')
  complete(w, 'B-build')
  const downstream = compose(w, node(w, 'C-build'), '', () => '')
  assert.match(downstream, /检查凭证 A-build/)
  assert.match(downstream, /检查凭证 B-build/)
  assert.ok(
    !compose(w, node(w, 'plan'), '', () => '<vertical-slice-rules>bad guide</vertical-slice-rules>').includes(
      'bad guide',
    ),
  )
})

test('主动合并未动过的旧测试步骤，保留调研依据、历史、独立审查、合入和原有的依赖', () => {
  const w = flow()
  change(w, {
    type: 'plan',
    tickets: [
      t('R', '复核范围', [], 'research'),
      t('A', '版本升序', ['R'], 'implementation'),
      t('B', '写入日志', ['A'], 'implementation'),
      t('C', '历史迁移', ['B'], 'implementation'),
    ],
    isolated: true,
  })
  for (const t of w.tickets.slice(1)) delete t.strategy
  complete(w, 'R-research')
  complete(w, 'R-review')
  change(w, { type: 'write', allow: true })
  complete(w, 'A-test')
  node(w, 'C-test').prompt = '我的测试范围'
  const approved = node(w, 'plan').revisions.at(-1)!
  const prior = JSON.stringify(w.steps.filter(n => n.ticket === 'A' || n.ticket === 'R'))
  const candidates = bundleCandidates(w)
  assert.deepEqual(
    candidates.map(c => c.ticket.id),
    ['B'],
  )
  const build = node(w, 'B-build')
  const oldSpace = build.space
  const op = { type: 'bundleTests' as const, plan: approved.id, ids: ['B'] }
  assert.throws(() => change(w, { ...op, ids: ['A', 'B'] }), /重新|变化/)
  assert.ok(node(w, 'B-test'))
  change(w, op)
  assert.equal(JSON.stringify(w.steps.filter(n => n.ticket === 'A' || n.ticket === 'R')), prior)
  assert.equal(w.writeAllowed, false)
  assert.equal(build.space, oldSpace)
  assert.equal(node(w, 'plan').revisions.length, 2)
  assert.deepEqual(node(w, 'plan').revisions[0], approved)
  assert.deepEqual(build.deps, ['A-merge'])
  assert.deepEqual(build.required, ['A-merge'])
  assert.deepEqual(node(w, 'B-review').deps, ['B-build'])
  assert.deepEqual(node(w, 'B-merge').deps, ['B-review'])
  assert.deepEqual(node(w, 'C-test').deps, ['B-merge'])
  assert.equal(w.tickets[2].strategy, 'reviewed')
  assert.ok(!w.steps.some(n => n.id === 'B-test'))
  assert.equal(node(w, 'C-test').prompt, '我的测试范围')
  assert.throws(() => change(w, op), /重新|变化/)
})
test('外部依赖、自定义传递、运行中、改派测试或执行过的节点不会被合并', () => {
  const w = flow()
  change(w, { type: 'plan', tickets: parts.map(t => ({ ...t, strategy: 'implementation' })) })
  const tests = bundleCandidates(w)
  assert.equal(tests.length, 3)
  node(w, 'A-test').inputs = { plan: 'order' }
  node(w, 'B-test').bot!.instructions = '专项检查，不可取消'
  w.steps.at(-1)!.deps.push('C-test')
  assert.equal(bundleCandidates(w).length, 0)
})
test('任务图按真实连线穿过旧验证项，进展和手工连线更新不改变卡片编号', () => {
  const w = flow()
  change(w, {
    type: 'plan',
    tickets: [
      t('A', '生成清单', [], 'implementation'),
      t('B', '生成报表'),
      t('V', '核对记录', ['A'], 'validation'),
      t('C', '显示明细', ['V']),
    ],
  })
  const rows = () => projectGraph(w, true).filter(r => r.item)
  const before = rows().map(r => r.id)
  assert.deepEqual(before, ['A-test', 'B-build', 'C-build'])
  assert.deepEqual(rows()[2].deps, ['A-test'])
  change(w, { type: 'connect', from: 'B-build', to: 'C-build' })
  assert.deepEqual(rows()[2].deps.sort(), ['A-test', 'B-build'])
  change(w, { type: 'write', allow: true })
  complete(w, 'A-test')
  assert.deepEqual(
    rows().map(r => r.id),
    before,
  )
  assert.equal(rows()[0].current.id, 'A-build')
  assert.deepEqual(node(w, 'C-build').deps, ['V-verify', 'B-build'])
})
