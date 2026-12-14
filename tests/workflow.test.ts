import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createFlow, ready, change, node, begin, settle } from '../src/shared/workflow.ts'
import type { Workflow, Action } from '../src/shared/types.ts'

const make = () => createFlow({ name: '报销', goal: '处理重提', root: 'C:/sample', agent: 'codex' })
function send(w: Workflow, ...ops: Action[]) {
  for (const op of ops) change(w, op)
}
function reply(w: Workflow, id: string, text: string, user = '开始') {
  const runId = crypto.randomUUID()
  begin(w, id, user, runId)
  settle(w, id, runId, { status: 'success', text })
}
const gate = (w: Workflow, id: string, text?: string) => change(w, { type: 'approve', id, text })
test('资料、会议与代码可独立完成。三方齐备后进入提问', () => {
  const w = make()
  assert.deepEqual(
    ready(w).map(n => n.id),
    ['read', 'meeting', 'repository'],
  )
  assert.throws(() => reply(w, 'ask', '开始提问'), /前置/)
  reply(w, 'read', '已有需求。')
  assert.deepEqual(
    ready(w).map(n => n.id),
    ['meeting', 'repository'],
  )
  assert.throws(() => gate(w, 'meeting'), /会议/)
  gate(w, 'meeting', '已和产品沟通')
  assert.throws(() => reply(w, 'ask', '未研读'), /代码仓库/)
  reply(w, 'repository', '已核对实现')
  assert.deepEqual(
    ready(w).map(n => n.id),
    ['ask'],
  )
})
test('验收以签署时的条款为准，集成通过也不能代替本人勾选', () => {
  const w = signed()
  send(w, { type: 'plan', tickets: [tickets[0]] }, { type: 'write', allow: true })
  for (const id of ['T1-test', 'T1-build', 'T1-review', 'verify']) reply(w, id, '完整证据\n[TANDEM:PASS]')
  assert.throws(() => gate(w, 'accept'), /逐条/)
  send(w, { type: 'check', key: 'spec-0', value: true }, { type: 'check', key: 'T1:0', value: true })
  gate(w, 'accept')
  assert.equal(node(w, 'accept').status, 'done')
  send(w, { type: 'reopen', id: 'T1-build' })
  assert.deepEqual(w.checks, [])
  assert.equal(node(w, 'accept').status, 'idle')
  assert.throws(() => reply(w, 'verify', '跳过重审'), /前置/)
})
test('画布拒绝循环、允许移除再恢复模板依赖。移动节点不改变对话', () => {
  const w = collect()
  send(w, { type: 'add', title: '接口约束', phase: 0, prompt: '列出接口契约', after: 'read', agent: 'dsh' })
  const x = w.steps.find(m => m.kind === 'custom')!
  send(w, { type: 'connect', from: x.id, to: 'ask' })
  assert.throws(() => send(w, { type: 'connect', from: 'ask', to: x.id }), /循环/)
  send(w, { type: 'connect', from: 'meeting', to: 'ask', remove: true })
  assert.ok(!node(w, 'ask').deps.includes('meeting'))
  assert.throws(() => send(w, { type: 'connect', from: 'meeting', to: 'ask', remove: true }), /不存在/)
  send(w, { type: 'connect', from: 'meeting', to: 'ask' })
  send(w, { type: 'layout', positions: { [x.id]: { x: 20, y: 10 } } })
  assert.equal(node(w, x.id).position?.y, 10)
  assert.equal(node(w, 'read').status, 'done')
  reply(w, x.id, '限制 2 次')
  gate(w, x.id)
  assert.equal(node(w, x.id).messages[1].agent, 'dsh')
  assert.deepEqual(
    ready(w).map(s => s.id),
    ['ask'],
  )
  send(w, { type: 'material', name: '新文件', content: '更正需求' })
  assert.equal(node(w, 'read').status, 'idle')
  assert.equal(node(w, x.id).stale, true)
  assert.equal(node(w, 'meeting').status, 'done')
})
function signed() {
  const w = align()
  reply(w, 'spec', '## 验收条件\n- [ ] 仅当前版本生效')
  gate(w, 'spec')
  gate(w, 'sign')
  return w
}
const tickets = [
  {
    id: 'T1',
    strategy: 'implementation' as const,
    title: '修改金额',
    covers: [1],
    brief: '修改保存与重提',
    criteria: ['生成新版本'],
    after: [],
  },
  {
    id: 'T2',
    strategy: 'implementation' as const,
    title: '审批',
    brief: '隔离旧结果',
    criteria: ['仍待审'],
    after: ['T1'],
  },
]
test('任务按指定依赖拆成独立的测试、实现、审查节点。拒绝环并把审查意见回流到实现', () => {
  const w = signed()
  assert.throws(
    () => change(w, { type: 'plan', tickets: [{ ...tickets[0], after: ['T2'] }, tickets[1]] }),
    /循环/,
  )
  change(w, { type: 'plan', tickets })
  assert.equal(w.steps.filter(s => s.phase === 2).length, 6)
  assert.deepEqual(
    ready(w).map(s => s.id),
    ['T1-test'],
  )
  assert.throws(() => reply(w, 'T1-test', '成功'), /授权/)
  send(w, { type: 'write', allow: true })
  reply(w, 'T1-test', '失败已复现\n[TANDEM:PASS]')
  reply(w, 'T1-build', '测试通过\n[TANDEM:PASS]')
  reply(w, 'T1-review', '缺少金额验证\n[TANDEM:CHANGES]')
  assert.throws(() => gate(w, 'T1-review'), /修复|审查/)
  send(w, { type: 'feedback', id: 'T1-review', target: 'T1-build', text: '补充金额校验' })
  assert.equal(node(w, 'T1-build').feedback, '补充金额校验')
  assert.deepEqual(
    ready(w).map(s => s.id),
    ['T1-build'],
  )
  reply(w, 'T1-build', '已补充\n[TANDEM:PASS]')
  reply(w, 'T1-review', '已复核\n[TANDEM:PASS]')
  assert.deepEqual(
    ready(w).map(s => s.id),
    ['T2-test'],
  )
  assert.equal(node(w, 'T1-review').revisions.length, 2)
})
function collect() {
  const w = make()
  reply(w, 'read', '需求摘要')
  reply(w, 'repository', '当前实现')
  gate(w, 'meeting', '改完重提')
  return w
}
function align() {
  const w = collect()
  reply(w, 'ask', '能否改金额？')
  reply(w, 'ask', '明确改后需要重新提交', '能，改完重提')
  gate(w, 'ask')
  reply(w, 'challenge', '仍需单独审批', '旧版先通过了呢？')
  gate(w, 'challenge')
  return w
}
test('必须回答第一轮并主动反问。旧的 Spec 确认不能沿用到修改后的规则', () => {
  const w = collect()
  reply(w, 'ask', '能否改金额？')
  assert.throws(() => gate(w, 'ask'), /回答/)
  reply(w, 'ask', '知道了', '允许')
  gate(w, 'ask')
  assert.throws(() => gate(w, 'challenge'), /反问/)
  reply(w, 'challenge', '待审', '旧审批？')
  gate(w, 'challenge')
  reply(w, 'spec', '初稿')
  assert.throws(() => gate(w, 'sign'), /前置/)
  gate(w, 'spec')
  gate(w, 'sign')
  assert.equal(w.signed, node(w, 'spec').revisions[0].id)
  send(w, { type: 'reopen', id: 'challenge', text: '新增场景' })
  assert.equal(w.signed, undefined)
  assert.equal(node(w, 'spec').revisions.length, 1)
  assert.equal(node(w, 'spec').stale, true)
  assert.throws(() => reply(w, 'plan', '不允许'), /前置/)
})

test('批量指派同类开发节点，只修改未运行的同类节点。集成可选择生成构建产物', () => {
  const w = signed()
  send(w, { type: 'plan', tickets }, { type: 'assign', id: 'T1-review', agent: 'claude', sameKind: true })
  assert.equal(node(w, 'T2-review').agent, 'claude')
  assert.equal(node(w, 'T1-build').bot?.agent, 'codex')
  send(w, { type: 'configure', id: 'verify', title: '实测', prompt: '执行 npm test', write: true })
  assert.equal(node(w, 'verify').write, true)
  send(w, { type: 'configure', id: 'ask', title: '提问', prompt: '', write: true })
  assert.equal(node(w, 'ask').write, false)
})

test('退回编辑 Spec 后，旧稿不能直接再次签署，修订后可恢复', () => {
  const w = signed()
  send(w, { type: 'feedback', id: 'sign', target: 'spec', text: '补充旧版本回调重试场景' })
  assert.equal(w.signed, undefined)
  assert.throws(() => gate(w, 'spec'), /修改/)
  send(w, { type: 'save', id: 'spec', text: '补充旧回调 - 新版仍需审批' })
  gate(w, 'spec')
  gate(w, 'sign')
  assert.equal(w.signed, node(w, 'spec').revisions.at(-1)?.id)
})

test('独立自定义节点也收到资料变更，之前的结果仅能作为历史', () => {
  const w = make()
  send(w, { type: 'add', phase: 0, title: '材料复核', prompt: '查找矛盾' })
  const s = w.steps.at(-1)!
  reply(w, s.id, '资料一致')
  gate(w, s.id)
  send(w, { type: 'materials', items: [{ name: '补充资料', content: '变更金额' }] })
  assert.equal(s.stale, true)
  assert.equal(s.status, 'idle')
})
