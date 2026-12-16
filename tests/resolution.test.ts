import { test } from 'node:test'
import assert from 'node:assert/strict'
import { begin, change, createFlow, node, settle, summary } from '../src/shared/workflow.ts'
import { releaseChecks } from '../src/shared/resolution.ts'
import { report } from '../src/shared/report.ts'
import { compose } from '../src/shared/prompts.ts'
import type { Workflow } from '../src/shared/types.ts'

const project = { name: '库存', root: 'C:/local', goal: '批量调拨' }
const prompt = (w: Workflow, id: string) => compose(w, node(w, id), '开始', () => '')
function respond(w: Workflow, id: string, text: string, input = '开始') {
  begin(w, id, input, id)
  settle(w, id, id, { status: 'success', text })
}
function align(user: string, later = '开始') {
  const w = createFlow(project)
  change(w, { type: 'approve', id: 'meeting', text: '按仓库管理' })
  respond(w, 'read', '资料已读')
  respond(w, 'repository', '仓库已读')
  respond(w, 'ask', '请确认备选方案')
  respond(w, 'ask', '目标已确认', user)
  change(w, { type: 'approve', id: 'ask' })
  respond(w, 'challenge', '边界已确认', later)
  change(w, { type: 'approve', id: 'challenge' })
  return w
}

test('需求对齐后仅沿允许的路径传递少打扰偏好，绝不放宽写入或签署', () => {
  for (const said of [
    '完全信任你，不必再提问了',
    '我充分信任，不需要反问',
    '剩下按推荐方案',
    '剩余事项全部采用你的推荐方案',
    '后面不要再问了',
  ]) {
    const w = align(said + '。内部备注甲')
    assert.match(prompt(w, 'spec'), /已表达少打扰偏好/)
    const plan = prompt(w, 'plan')
    assert.match(plan, /已表达少打扰偏好/)
    assert.doesNotMatch(plan, /内部备注甲/)
    assert.equal(w.writeAllowed, false)
    assert.equal(w.signed, undefined)
    change(w, { type: 'route', from: 'ask', to: 'challenge', pass: 'result' })
    assert.doesNotMatch(prompt(w, 'plan'), /已表达少打扰偏好|内部备注甲/)
  }
  assert.doesNotMatch(prompt(align('不要按推荐方案'), 'plan'), /已表达少打扰偏好/)
  assert.doesNotMatch(prompt(align('不用再问了', '改一下，后面逐项问我'), 'plan'), /已表达少打扰偏好/)
})

function planned() {
  const w = align('完全信任你，不必再提问了')
  respond(w, 'spec', '- [ ] 调拨单可保存')
  change(w, { type: 'approve', id: 'spec' })
  change(w, { type: 'approve', id: 'sign' })
  change(w, {
    type: 'plan',
    tickets: [
      { id: 'A', title: '调拨单', brief: '新增调拨单', criteria: ['保存成功'], covers: [1], after: [] },
      { id: 'B', title: '调拨查询', brief: '查询调拨单', criteria: ['可查询'], after: ['A'] },
    ],
  })
  change(w, { type: 'write', allow: true })
  return w
}
const issue = { summary: '测试重复扣了两次库存', impact: '重试会影响库存', next: '检查去重后复测' }
const reply = (report: unknown, decision = 'BLOCKED', body = '运行库存测试后发现重复扣减') =>
  body + '\nTANDEM_REPORT ' + JSON.stringify(report) + '\n[TANDEM:' + decision + ']'

test('开发节点区分技术排查和人要做的决定，未通过不放行，也不会把协议原文当产物', () => {
  for (const kind of ['technical', 'business', 'permission', 'environment', 'upstream']) {
    const w = planned()
    const a = node(w, 'A-build')
    assert.match(prompt(w, a.id), /已表达少打扰偏好/)
    assert.match(prompt(w, a.id), /TANDEM_REPORT/)
    respond(w, a.id, reply({ kind, ...issue }))
    assert.equal(a.status, 'waiting')
    assert.equal(a.revisions.at(-1)?.report?.kind, kind)
    const reason = a.revisions.at(-1)?.report
    assert.ok(reason && reason.kind !== 'done')
    assert.equal(reason.summary, issue.summary)
    assert.doesNotMatch(a.messages.at(-1)!.text, /TANDEM_REPORT/)
    assert.doesNotMatch(a.revisions.at(-1)!.content, /TANDEM_REPORT/)
    assert.throws(() => begin(w, 'B-build', '开始', 'next'), /前置/)
    assert.throws(() => change(w, { type: 'approve', id: a.id }), /重新|重跑/)
  }
})
test('无证据、无效说明和与状态冲突的结论均不能放行，旧版有正文的结论仍可用', () => {
  for (const text of [
    reply({ kind: 'technical', ...issue }, 'PASS'),
    reply({ kind: 'done' }, 'PASS', ''),
    '只有一句话\nTANDEM_REPORT {bad}\n[TANDEM:PASS]',
    '两个状态\n[TANDEM:BLOCKED]\n[TANDEM:PASS]',
    reply({ kind: 'done', checks: [''] }, 'PASS'),
  ]) {
    const w = planned()
    respond(w, 'A-build', text)
    assert.equal(node(w, 'A-build').status, 'waiting')
    assert.ok(node(w, 'A-build').proofIssue)
  }
  const w = planned()
  respond(w, 'A-build', '测试通过\n[TANDEM:PASS]')
  assert.equal(node(w, 'A-build').status, 'done')
})

test('上线前核验随当前通过的产出交付，独立记录且不能代替验收，重做后不沿用旧结果', () => {
  const w = planned()
  const text = '上线前在目标环境检查索引，缺失时暂停发布'
  const finish = () =>
    respond(w, 'A-build', reply({ kind: 'done', checks: [text] }, 'PASS', '保存和重试已在本地通过'))
  finish()
  assert.equal(node(w, 'A-build').status, 'done')
  const [entry] = releaseChecks(w)
  assert.equal(entry.text, text)
  assert.equal(entry.step.id, 'A-build')
  const key = entry.key
  assert.equal(entry.verified, undefined)
  assert.match(report(w, []).join('\n'), /上线前核验[\s\S]*目标环境检查索引/)
  const q = prompt(w, 'verify')
  assert.match(q, /上线前核验[\s\S]*目标环境检查索引/)
  node(w, 'verify').inputs = { 'B-build': 'order' }
  assert.doesNotMatch(prompt(w, 'verify'), /目标环境检查索引/)
  change(w, { type: 'releaseCheck', key, note: '预发布库已验，索引完整' })
  assert.equal(releaseChecks(w)[0].verified?.note, '预发布库已验，索引完整')
  assert.deepEqual(w.checks, [])
  assert.equal(node(w, 'accept').status, 'idle')
  change(w, { type: 'reopen', id: 'A-build' })
  assert.equal(releaseChecks(w).length, 0)
  finish()
  assert.equal(releaseChecks(w)[0].verified, undefined)
  assert.notEqual(releaseChecks(w)[0].key, key)
  assert.throws(() => change(w, { type: 'releaseCheck', key, note: '旧版本' }), /版本/)
})
test('要求工具结果时，附带上线前核验的成功声明也不能绕过', () => {
  const w = planned()
  w.requireToolTrace = true
  respond(w, 'A-build', reply({ kind: 'done', checks: ['上线前用目标版本核验'] }, 'PASS'))
  assert.equal(node(w, 'A-build').status, 'waiting')
  assert.match(node(w, 'A-build').proofIssue!, /工具结果/)
  assert.equal(releaseChecks(w).length, 0)
})

test('重要业务决定优先显示，不能让另一个任务的排查结果遮住提问', () => {
  const w = planned()
  change(w, { type: 'reopen', id: 'plan' })
  change(w, {
    type: 'plan',
    tickets: [
      { id: 'A', title: '保存调拨', brief: '保存', criteria: ['已保存'], covers: [1], after: [] },
      { id: 'B', title: '审批列表', brief: '显示', criteria: ['可以查看'], after: [] },
    ],
  })
  change(w, { type: 'write', allow: true })
  respond(w, 'A-build', reply({ kind: 'technical', ...issue }))
  respond(w, 'B-build', reply({ kind: 'business', ...issue, summary: '删除后还要保留记录吗？' }))
  assert.equal(summary(w).currentId, 'B-build')
  assert.equal(summary(w).attentionLabel, '需要你决定')
})
test('自动协作清单只列允许看到的已交付节点，顺序依赖不转交问题', () => {
  const w = planned()
  change(w, { type: 'project', name: w.name, goal: w.goal, autoConsult: true })
  respond(w, 'A-build', reply({ kind: 'done' }, 'PASS'))
  assert.match(prompt(w, 'B-build'), /可只读询问的上游[\s\S]*A-build/)
  node(w, 'B-build').inputs = { 'A-build': 'order' }
  assert.doesNotMatch(prompt(w, 'B-build'), /可只读询问的上游|仓库已读/)
  change(w, { type: 'project', name: w.name, goal: w.goal, autoResolve: false })
  assert.equal(w.autoConsult, false)
})
test('仅当前版本的技术问题可以续查，非技术原因不得触发隔离审查自动退回', () => {
  const w = planned()
  change(w, { type: 'reopen', id: 'plan' })
  change(w, {
    type: 'plan',
    tickets: [{ id: 'A', title: '保存调拨', brief: '保存', criteria: ['已保存'], covers: [1], after: [] }],
    isolated: true,
    reworkLimit: 2,
  })
  change(w, { type: 'write', allow: true })
  change(w, { type: 'auto', enabled: true })
  respond(w, 'A-build', reply({ kind: 'done' }, 'PASS'))
  respond(w, 'A-review', reply({ kind: 'permission', ...issue }, 'CHANGES'))
  assert.equal(node(w, 'A-build').status, 'done')
  assert.equal(node(w, 'A-review').status, 'waiting')
  assert.equal(w.auto, false)
  assert.equal(w.exchanges?.length ?? 0, 0)
})

test('Tandem Issue 的各角色使用项目发布约定，建议只从已通过的结构化报告交付，不干扰普通项目', () => {
  const w = planned()
  const release = { level: 'minor', reason: '增加批量调拨入口，旧入口仍可使用。' }
  const text = reply({ kind: 'done', release }, 'PASS', '已实际验证两个入口。')
  assert.doesNotMatch(prompt(w, 'A-build'), /Tandem 项目发布规则/)
  w.issue = 31
  for (const id of ['read', 'ask', 'plan', 'A-build', 'verify', 'accept']) {
    const guide = prompt(w, id)
    assert.match(guide, /Tandem 项目发布规则[\s\S]*patch[\s\S]*minor[\s\S]*major/)
    assert.match(guide, /不能授权推送/)
  }
  assert.doesNotMatch(prompt(w, 'plan'), /release 是仅含/)
  assert.match(prompt(w, 'verify'), /整个 PR/)
  assert.match(prompt(w, 'A-build'), /release 是仅含/)
  respond(w, 'A-build', text)
  const step = node(w, 'A-build')
  assert.equal(step.status, 'done')
  assert.doesNotMatch(step.messages.at(-1)!.text, /TANDEM_REPORT/)
  assert.match(prompt(w, 'B-build'), /增加批量调拨入口/)
  node(w, 'B-build').inputs = { 'A-build': 'order' }
  assert.doesNotMatch(prompt(w, 'B-build'), /增加批量调拨入口/)
  change(w, { type: 'reopen', id: 'A-build' })
  respond(w, 'A-build', reply({ kind: 'done', release: { ...release, push: true } }, 'PASS'))
  assert.match(node(w, 'A-build').proofIssue!, /格式/)
  assert.doesNotMatch(prompt(w, 'verify'), /增加批量调拨入口/)
  const standalone = planned()
  respond(standalone, 'A-build', text)
  assert.equal(node(standalone, 'A-build').status, 'waiting')
})

test('发布建议按源码和验收结果预选，不能把认领、局部测试、待复核或过期结果当作整体验证', async () => {
  const { reviewRelease, releaseWarnings } = await import('../src/shared/issue-release.ts')
  const w = planned()
  w.issue = 31
  const initial = { level: 'minor' as const, reason: '预判需要新增入口' }
  const tree = 'e'.repeat(40)
  const assess = () => reviewRelease(w, tree, initial)
  assert.equal(assess().recommended, undefined)
  const done = (id: string, level: string, reason: string) =>
    respond(w, id, reply({ kind: 'done', release: { level, reason } }, 'PASS'))
  done('A-build', 'major', '旧格式不再支持。')
  done('B-build', 'patch', '修复边界。')
  assert.equal(assess().recommended, undefined)
  done('verify', 'minor', '有新增入口，旧用法保留。')
  assert.equal(assess().recommended, undefined)
  const verify = node(w, 'verify')
  verify.revisions.at(-1)!.releaseTree = tree
  const current = assess()
  assert.equal(current.recommended?.level, 'minor')
  assert.equal(current.recommended?.reason, '有新增入口，旧用法保留。')
  assert.ok(releaseWarnings(current, 'minor').some(msg => msg.includes('major')))
  const earlier = reviewRelease(w, 'c'.repeat(40), initial)
  assert.ok(
    releaseWarnings(earlier, 'patch').some(msg => msg.includes('major')),
    '降级提示必须优先显示最高风险',
  )
  assert.ok(releaseWarnings(current, 'major').some(msg => msg.includes('不兼容')))
  assert.equal(reviewRelease(w, 'c'.repeat(40), initial).recommended, undefined)
  verify.ticket = 'A'
  assert.equal(assess().recommended, undefined)
  verify.ticket = undefined
  verify.proofIssue = '未收到工具结果'
  assert.equal(assess().recommended, undefined)
  verify.proofIssue = undefined
  change(w, { type: 'reopen', id: 'A-build' })
  assert.equal(assess().recommended, undefined)
  assert.ok(!assess().signals.some(i => i.level === 'major'))
})
