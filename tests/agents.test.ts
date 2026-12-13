import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Stream } from '../src/main/agents/stream.ts'
import type { Agent, Trace } from '../src/shared/types.ts'

test('三种真实的 JSONL 格式都能还原会话、工具、最终回答；不写入私有推理', () => {
  const fixtures: Partial<Record<Agent, unknown[]>> = {
    codex: [
      { type: 'thread.started', thread_id: 'r1' },
      { type: 'turn.started' },
      { type: 'item.started', item: { id: 'c', type: 'command_execution', command: 'npm test' } },
      {
        type: 'item.completed',
        item: { id: 'c', type: 'command_execution', aggregated_output: 'ok', exit_code: 0 },
      },
      { type: 'item.completed', item: { type: 'reasoning', text: 'not-for-log' } },
      { type: 'item.completed', item: { type: 'agent_message', text: '结论' } },
      { type: 'turn.completed', usage: { input_tokens: 2 } },
    ],
    claude: [
      { type: 'system', subtype: 'init', session_id: 'r1' },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'not-for-log' },
            { type: 'tool_use', id: 'c', name: 'Bash', input: { command: 'npm test' } },
          ],
        },
      },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c', content: 'ok' }] } },
      {
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '结' } },
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: '结论' }] } },
      { type: 'result', subtype: 'success', result: '结论', usage: { input_tokens: 3 } },
    ],
    dsh: [
      { type: 'session', sessionId: 'r1' },
      { type: 'thinking', text: 'not-for-log' },
      { type: 'tool_call', tool: 'run', callId: 'c', input: { command: 'npm test' } },
      { type: 'tool_result', callId: 'c', status: 'completed', result: 'ok' },
      { type: 'status', phase: 'step_end', usage: { inputTokens: 2 } },
      { type: 'text', text: '初步结论' },
      { type: 'final', text: '结论' },
    ],
  }
  for (const agent of Object.keys(fixtures) as Agent[]) {
    const events: Trace[] = []
    const stream = new Stream(agent, e => events.push(e))
    for (const e of fixtures[agent]!) stream.line(JSON.stringify(e))
    assert.deepEqual(stream.end(0), { status: 'success', text: '结论' })
    assert.equal(stream.session, 'r1')
    for (const kind of ['tool', 'result', 'usage'])
      assert.ok(
        events.some(e => e.kind === kind),
        agent + ' ' + kind,
      )
    assert.doesNotMatch(JSON.stringify(events), /not-for-log/)
  }
})
test('实际子进程接收中文且不把输入拼进命令，停止后不接受迟到的结果', async () => {
  const { launch, cliArgs } = await import('../src/main/agents/process.ts')
  const { resolve } = await import('node:path')
  const { writeFileSync, mkdirSync } = await import('node:fs')
  mkdirSync('.local', { recursive: true })
  const stub = resolve('.local', '外部工具 模拟.cjs')
  writeFileSync(
    stub,
    [
      "let data='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>data+=c);process.stdin.on('end',()=>{",
      "if(data==='sleep')return setTimeout(()=>process.exit(0),15000);",
      "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:data}}));",
      "console.log(JSON.stringify({type:'turn.completed'}))})",
    ].join('\n'),
  )
  const config = {
    program: process.execPath,
    args: [stub],
    host: 'native' as const,
    cwd: process.cwd(),
    agent: 'codex' as const,
    timeoutMs: 30000,
  }
  const text = '中文 \\ "Hello" & exit 1\n第二行🔬'
  const p = launch(config, text, () => {})
  assert.equal((await p.result).text, text)
  const long = launch(config, 'sleep', () => {})
  await new Promise(resolve => setTimeout(resolve, 130))
  const at = Date.now()
  long.cancel()
  assert.equal((await long.result).status, 'cancelled')
  assert.ok(Date.now() - at < 4500, '真正停止工作进程')
  assert.ok(cliArgs('codex', '', false).includes('read-only'))
  assert.ok(cliArgs('codex', '', true).includes('workspace-write'))
  assert.ok(cliArgs('claude', '', false).includes('stream-json'))
  assert.deepEqual(cliArgs('dsh', '', false), [
    '--profile',
    'headless',
    '--permission-mode',
    'read-only',
    '--approval-policy',
    'never',
    '--json',
    '-',
  ])
})
test('进程返回 0 也需收到终态事件，Agent 报错或异常断流不能完成节点', () => {
  const c = new Stream('claude', () => {})
  c.line('{"type":"result","is_error":true,"result":"unauthorized"}')
  assert.equal(c.end(0).status, 'error')
  const d = new Stream('dsh', () => {})
  d.line('{"type":"text","text":"处理了一半"}')
  assert.equal(d.end(0).status, 'error')
  const e = new Stream('codex', () => {})
  e.line('{"type":"turn.failed","error":{"message":"network error"}}')
  assert.match(e.end(1).error || '', /network error/)
})
