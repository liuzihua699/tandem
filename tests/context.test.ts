import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { begin, change, createFlow, node, settle } from '../src/shared/workflow.ts'
import { compose } from '../src/shared/prompts.ts'
const w = createFlow({ name: '重提', root: 'C:/test', goal: '版本审批', agent: 'codex' })
const load = (s: string) => readFileSync('resources/matt/' + s + '/SKILL.md', 'utf8')
const prompt = (id: string, user = '下一步') => compose(w, node(w, id), user, load)
test('会议笔记不泄漏到独立研读，切换 Agent 后带上完整问答，Spec 可以追溯两轮', () => {
  change(w, { type: 'material', name: '需求.md', content: '独立材料' })
  change(w, { type: 'approve', id: 'meeting', text: '会议规则' })
  assert.match(prompt('read'), /独立材料/)
  assert.doesNotMatch(prompt('read'), /会议规则/)
  let i = 0
  const go = (id: string, text: string, user = '开始') => {
    const r = 'run' + ++i
    begin(w, id, user, r)
    settle(w, id, r, { status: 'success', text })
  }
  go('read', '发现矛盾')
  go('repository', '仓库依据')
  assert.match(prompt('ask'), /仓库依据/)
  assert.match(prompt('ask'), /会议规则/)
  assert.match(prompt('ask'), /发现矛盾/)
  assert.match(prompt('ask'), /grill-with-docs/)
  go('ask', '何时生效？')
  change(w, { type: 'assign', id: 'ask', agent: 'claude' })
  assert.match(prompt('ask', '重提后'), /何时生效/)
  go('ask', '变更规则确认', '触发条件是重提')
  change(w, { type: 'approve', id: 'ask' })
  go('challenge', '保留待审状态', '如何处理迟到结果？')
  change(w, { type: 'approve', id: 'challenge' })
  const spec = prompt('spec')
  for (const str of ['触发条件是重提', '如何处理迟到结果', '保留待审状态', 'to-spec', 'Problem Statement'])
    assert.ok(spec.includes(str), str)
  assert.doesNotMatch(spec, /publish it to the project issue tracker/i)
  change(w, { type: 'route', from: 'ask', to: 'challenge', pass: 'result' })
  assert.doesNotMatch(prompt('spec'), /触发条件是重提/)
  assert.match(prompt('spec'), /变更规则确认/)
  change(w, { type: 'route', from: 'ask', to: 'challenge', pass: 'order' })
  assert.doesNotMatch(prompt('spec'), /触发条件是重提|变更规则确认/)
})
