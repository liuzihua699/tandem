// Offline Codex protocol fixture for the developer lane. Never touches GitHub.
const fs = require('node:fs')
const path = require('node:path')
if (process.argv.includes('--version')) {
  console.log('codex-cli 1.0.0')
  process.exit(0)
}
if (process.env.GH_TOKEN === 'tandem-test-marker') process.exit(19)
const prompt = fs.readFileSync(0, 'utf8')
const pack = o => console.log(JSON.stringify(o))
const nodeTitle = prompt.match(/单个节点「([^」]+)」/)?.[1]
if (nodeTitle) {
  // The only write-capable fixture runs within this suite's temporary clone.
  const assert = require('node:assert/strict')
  const { spawnSync } = require('node:child_process')
  const root = path.join(path.dirname(__dirname), 'data', 'issue-projects')
  const relative = path.relative(root, process.cwd())
  assert.match(relative, /^issue-42-[0-9a-f-]+[\\/]tandem$/)
  assert.ok(prompt.includes('本需求来自 GitHub Issue #42') && !prompt.includes('不对外的讨论'))
  const title = '无会议时支持主动跳过'
  const check = pass => {
    const command = 'node --test meeting.test.mjs'
    const id = String(pass)
    pack({ type: 'item.started', item: { type: 'command_execution', id, command } })
    const result = spawnSync(process.execPath, ['--test', 'meeting.test.mjs'], {
      windowsHide: true,
      encoding: 'utf8',
    })
    assert.equal(result.status, pass ? 0 : 1)
    if (!pass) assert.match(result.stdout, /ERR_ASSERTION/)
    pack({
      type: 'item.completed',
      item: {
        type: 'command_execution',
        id,
        command,
        exit_code: result.status,
        aggregated_output: result.stdout,
      },
    })
  }
  assert.match(prompt, /Tandem 项目发布规则/)
  const done = reason =>
    '执行 node --test meeting.test.mjs，四项断言均通过。\nTANDEM_REPORT ' +
    JSON.stringify({ kind: 'done', checks: [], release: { level: 'minor', reason } }) +
    '\n[TANDEM:PASS]'
  let answer
  switch (nodeTitle) {
    case 'AI 研读文档':
      answer = '没有会议时可以选择跳过，其他前置要求不变。'
      break
    case '代码仓库':
      answer = '当前 ' + fs.readFileSync('meeting.ts', 'utf8') + ' 没有判断 skipped。'
      break
    case 'AI 向我提问':
      answer = '跳过会议后仍等待文档和代码研读吗？建议保留。'
      break
    case '我反问 AI':
      answer = '不会进入提问。文档和代码研读仍然是前置条件。'
      break
    case '编写 Spec':
      answer = '- [ ] 无会议可明确跳过，且等待其他前置任务。'
      break
    case '开始实施':
      answer = JSON.stringify({
        tickets: [
          {
            id: 'T1',
            title,
            brief: '提供无会议分支并校验前置条件。',
            files: ['meeting.ts'],
            criteria: ['跳过且前置完成才能继续'],
            strategy: 'delivery',
            covers: [1],
            after: [],
          },
        ],
      })
      break
    case title:
      assert.ok(process.argv.includes('workspace-write'))
      check(false)
      fs.writeFileSync(
        'meeting.ts',
        'export function canContinue(notes, skipped, ready) {\n  const meetingIsOptional = skipped === true\n  return (Boolean(notes) || meetingIsOptional) && ready\n}\n',
      )
      check(true)
      answer = done('新增无会议入口，保留原确认流程。')
      break
    case '独立审查':
      assert.match(prompt, /独立核对实际差异/)
      assert.match(prompt, /新增无会议入口/)
      check(true)
      answer = done('独立核对通过，既有笔记仍可使用。')
      break
    case '集成验证':
      assert.match(prompt, /整个 PR/)
      assert.match(prompt, /独立核对通过/)
      check(true)
      answer = done('无会议时新增跳过选项，原有笔记和确认流程兼容。')
      break
    default:
      throw Error('Unexpected node ' + nodeTitle)
  }
  pack({ type: 'item.completed', item: { type: 'agent_message', text: answer } })
  pack({ type: 'turn.completed', usage: { input_tokens: 82, output_tokens: 45 } })
  return
}
if (!process.argv.includes('read-only') || process.argv.includes('workspace-write')) process.exit(7)
if (!['patch', 'minor', 'major'].every(level => prompt.includes(level)) || !prompt.includes('不能授权推送'))
  process.exit(20)
const message = prompt.split('## 用户消息\n').at(-1).trim()
let text = '建议明确提供「本次无会议」选项。没有会议时，是否仍需等待文档和仓库研读？'
if (message.includes('模拟中断')) process.exit(6)
if (message.includes('模拟等待')) setTimeout(() => {}, 15000)
if (prompt.includes('[tandem:proposal]')) {
  if (!prompt.includes('角色指令') || !prompt.includes('没有会议')) process.exit(8)
  text = JSON.stringify({
    title: '无会议时允许继续需求对齐',
    body: '## 当前问题\n没有会议时，空笔记阻塞流程。\n\n## 期望行为\n用户可以明确选择本次无会议。\n\n## 验收条件\n- 仍等待文档和仓库研读完成\n- 已写笔记保持原确认流程',
  })
}
if (prompt.includes('[tandem:brief]')) {
  if (prompt.includes('不对外的讨论') || !prompt.includes('角色指令')) process.exit(9)
  text = JSON.stringify({
    name: '产品会议笔记支持主动跳过',
    release: { level: 'minor', reason: '预计会新增可选的需求对齐方式。' },
    goal: '未开会时也能继续需求对齐',
    scope: ['仅调整会议节点及前置条件', '保留已有笔记和确认记录'],
    criteria: ['没有笔记时可以明确跳过', '其他前置条件未满足时不开始提问'],
    questions: ['是否允许事后补记？'],
  })
}
if (fs.existsSync(path.join(__dirname, 'break-brief')) && prompt.includes('[tandem:brief]')) text = '无法解析'
pack({ type: 'item.completed', item: { type: 'agent_message', text } })
pack({ type: 'turn.completed', usage: { input_tokens: 58, output_tokens: 17 } })
