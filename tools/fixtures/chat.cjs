// Small stdout fixtures used by UI tests. There is no network access or access to a real account.
const { readFileSync, existsSync } = require('node:fs')
const agent = process.argv[2]
if (process.argv.includes('--version')) {
  console.log(agent + ' 2.0.0 (fixture)')
  process.exit(0)
}
if (process.argv.includes('--help')) {
  console.log('headless --json')
  process.exit(0)
}
const input = readFileSync(0, 'utf8')
const send = x => console.log(JSON.stringify(x))
const message = input.split('## 用户消息\n').at(-1).trim()
if (message.endsWith('请返回错误')) {
  console.error('本地测试服务暂时不可用')
  process.exit(1)
}
let text = '本次需求涉及导入、校验和错误反馈。建议先确认重复值的处理规则。'
if (message.includes('重复的行'))
  text =
    '建议保留第一条有效记录，并标记其余重复行。\n\n- 先按唯一编号分组\n- 标记每一条重复记录的原始行号\n- 导出前展示有效数和重复数'
else if (message.includes('怎么验收'))
  text =
    '可以用一个小样本验收。\n\n| 输入编号 | 预期 |\n| --- | --- |\n| A、B、A | 有效 2 行，重复 1 行 |\n| A、A、A | 有效 1 行，重复 2 行 |'
else if (message.includes('独立校验')) text = '独立校验完成。'
function reply() {
  switch (agent) {
    case 'codex':
      send({ type: 'thread.started', thread_id: 'local-test' })
      send({ type: 'item.completed', item: { type: 'agent_message', text } })
      send({ type: 'turn.completed', usage: { input_tokens: 123, output_tokens: 65 } })
      break
    case 'claude':
    case 'qwen':
      send({ type: 'result', subtype: 'success', result: text, is_error: false })
      break
    case 'dsh':
      send({ type: 'final', text })
      break
    case 'pi':
      send({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }] } })
      send({ type: 'agent_end' })
      break
    case 'opencode':
      send({ type: 'step_start' })
      send({ type: 'text', part: { text } })
      send({ type: 'step_finish', part: { reason: 'stop' } })
      break
    case 'gemini':
      send({ type: 'message', role: 'assistant', content: text, delta: true })
      send({ type: 'result', status: 'success' })
      break
    case 'copilot':
      send({ type: 'assistant.message', data: { content: text } })
      send({ type: 'result', data: { exitCode: 0 } })
      break
    default:
      throw Error('unexpected agent')
  }
}
if (message.endsWith('并行验证')) {
  const started = Date.now()
  const timer = setInterval(() => {
    if (existsSync(require('node:path').join(__dirname, 'finish-jobs')) || Date.now() - started > 60000) {
      clearInterval(timer)
      reply()
    }
  }, 80)
} else setTimeout(reply, message.endsWith('等待取消') ? 20000 : 70)
