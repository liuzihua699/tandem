/** Deterministic process adapter used only in isolated tests, never packaged. */
const { readFileSync, writeFileSync, existsSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
const { strict: assert } = require('node:assert')
const args = process.argv.slice(2),
  agent = args.shift()
if (args.includes('--version')) {
  console.log(agent + ' 1.0.0 (fixture)')
  process.exit(0)
}
if (args.includes('--help')) {
  console.log('headless --json')
  process.exit(0)
}
if (!process.cwd().includes('tandem-fixture-') || !existsSync('.test-workspace'))
  throw Error('Only a disposable directory is supported')
const send = data => console.log(JSON.stringify(data))
const prompt = readFileSync(0, 'utf8')
const title = /单个节点「([^」]+)」/.exec(prompt)?.[1] || ''
const message = prompt.split('## 本次输入\n').at(-1)
if (agent === 'codex') send({ type: 'thread.started', thread_id: 'fixture-test-1' })
if (agent === 'claude')
  send({ type: 'system', subtype: 'init', session_id: 'fixture-test-2', tools: ['Read'] })
if (agent === 'dsh') send({ type: 'session', sessionId: 'fixture-test-3' })
if (message === 'SLOW_RUN') {
  setTimeout(() => process.exit(2), 60000)
  return
}
if (message === 'ERROR_RUN') {
  console.error('Synthetic failure · password=do_not_save_this_value')
  process.exit(9)
}
let text = ''
function test(pass) {
  const result = spawnSync(process.execPath, ['--test', 'tax.test.cjs'], {
    encoding: 'utf8',
    windowsHide: true,
  })
  assert.equal(result.status, pass ? 0 : 1)
  const cmd = 'node --test tax.test.cjs'
  if (agent === 'codex') {
    send({ type: 'item.started', item: { type: 'command_execution', id: 'c', command: cmd } })
    send({
      type: 'item.completed',
      item: {
        type: 'command_execution',
        id: 'c',
        command: cmd,
        aggregated_output: result.stdout,
        exit_code: result.status,
      },
    })
  }
}

if (prompt.includes('并行交付验收')) {
  const payload = JSON.parse(prompt.split('## 所依据的上下文\n').at(-1).split('\n\n## 本次输入')[0])
  const t = payload.本次任务
  const marker = t?.id === 'API' ? 'api' : 'schema'
  const afterMerge =
    marker === 'schema' &&
    existsSync('schema.cjs') &&
    readFileSync('schema.cjs', 'utf8').includes('保留主工程新增')
  const check = (file, pass) => {
    const result = spawnSync(process.execPath, ['--test', file], { encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, pass ? 0 : 1)
    const command = 'node --test ' + file
    const id = 'test-' + file
    if (agent === 'codex') {
      send({ type: 'item.started', item: { type: 'command_execution', command, id } })
      send({
        type: 'item.completed',
        item: {
          type: 'command_execution',
          command,
          id,
          exit_code: result.status,
          aggregated_output: result.stdout,
        },
      })
    } else if (agent === 'claude') {
      send({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Bash', input: command, id }] },
      })
      send({
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', content: result.stdout, tool_use_id: id, is_error: !!result.status },
          ],
        },
      })
    } else {
      send({ type: 'tool_call', tool: 'shell', input: command, callId: id })
      send({
        type: 'tool_result',
        status: result.status ? 'error' : 'success',
        result: result.stdout,
        callId: id,
      })
    }
  }
  switch (title) {
    case '开始实施':
      assert.ok(payload.签署版本?.content.includes('接口'))
      text = JSON.stringify({
        tickets: [
          {
            id: 'API',
            title: '实施接口 A',
            strategy: 'implementation',
            brief: '正整数参数校验',
            criteria: ['非正数拒绝'],
            files: ['api.cjs'],
            after: [],
            covers: [1],
          },
          {
            id: 'DB',
            title: '调整表结构 B',
            strategy: 'implementation',
            brief: '增加一项版本字段',
            criteria: ['字段存在'],
            files: ['schema.cjs'],
            after: [],
            covers: [2],
          },
          {
            id: 'E2E',
            title: '接口和数据结构联调',
            strategy: 'validation',
            brief: '两项验证需同时通过',
            criteria: ['联调成功'],
            after: ['API', 'DB'],
            covers: [1, 2],
          },
        ],
      })
      break
    case '编写失败测试':
      assert.ok(process.cwd().includes('task-spaces'))
      writeFileSync(
        marker + '.test.cjs',
        marker === 'api'
          ? "const assert=require('node:assert/strict');const api=require('./api.cjs');assert(!api(0));assert(api(1))\n"
          : "const assert=require('node:assert/strict');assert(require('./schema.cjs').includes('version'))\n",
      )
      check(marker + '.test.cjs', false)
      text = '失败测试已复现 ' + marker + '\n[TANDEM:PASS]'
      break
    case '实现与自测':
      assert.ok(process.cwd().includes('task-spaces'))
      if (marker === 'api' && payload.退回意见) {
        assert.match(payload.退回意见, /数字字符串/)
        writeFileSync('api.cjs', "module.exports = n => typeof n === 'number' && n > 0\n")
        writeFileSync('api.test.cjs', readFileSync('api.test.cjs', 'utf8') + "assert(!api('1'))\n")
      } else
        writeFileSync(
          marker + '.cjs',
          marker === 'api'
            ? 'module.exports = n => n > 0\n'
            : (afterMerge ? '// 保留主工程新增\n' : '') + "module.exports = ['id','version']\n",
        )
      check(marker + '.test.cjs', true)
      text = '对应测试已通过 ' + marker + '\n[TANDEM:PASS]'
      break
    case '独立审查':
      check(marker + '.test.cjs', true)
      assert.equal(existsSync(marker === 'api' ? 'schema.cjs' : 'api.cjs'), afterMerge)
      if (marker === 'api' && require(require('node:path').resolve('api.cjs'))('1')) {
        text = '需补充类型判断，拒绝数字字符串，保留原测试并增加回归断言。\n[TANDEM:CHANGES]'
      } else text = '已复核 ' + marker + ' 的差异和测试\n[TANDEM:PASS]'
      break
    case '独立验证':
    case '集成验证':
      assert.ok(!process.cwd().includes('task-spaces'))
      check('api.test.cjs', true)
      check('schema.test.cjs', true)
      text = '两项联调通过\n[TANDEM:PASS]'
      break
    default:
      assert.ok(title.startsWith('协作 · '))
      assert.equal(agent, 'claude')
      assert.ok(prompt.includes('请检查分支边界'))
      text = '建议在两条分支完成后再进行联调。'
  }
} else
  switch (title) {
    case '代码仓库':
      assert.ok(prompt.includes('代码仓库') && args.includes('read-only'))
      text = '代码依据 tax.cjs。'
      break
    case 'AI 研读文档':
      assert.ok(prompt.includes('Rule PDF'))
      assert.ok(prompt.includes('金额小于零'))
      assert.ok(!prompt.includes('会议规则'))
      text = '文档约定不允许负金额。'
      break
    case 'AI 向我提问':
      assert.ok(prompt.includes('会议规则'))
      text = prompt.includes('零不通过') ? '已确认，金额为零也拒绝。' : '金额为零是否可以提交？'
      break
    case '我反问 AI':
      assert.ok(prompt.includes('零不通过'))
      text = '需要拒绝零值。'
      break
    case '编写 Spec':
      assert.ok(prompt.includes('需要拒绝零值'))
      text = '# 金额验证\n- [ ] 拒绝小于等于零的金额'
      break
    case '开始实施':
    case '拆分开发任务':
      assert.ok(prompt.includes('签署版本'))
      text = JSON.stringify({
        tickets: [
          {
            id: 'T1',
            title: '检查金额',
            covers: [1],
            brief: '只允许正数',
            criteria: ['金额 0 和 -1 均被拒绝'],
            after: [],
          },
        ],
      })
      break
    case '编写失败测试':
      assert.ok(args.includes('workspace-write'))
      writeFileSync(
        'tax.test.cjs',
        "const validate=require('./tax.cjs');const assert=require('node:assert/strict');assert.equal(validate(0),false);assert.equal(validate(-1),false);assert.equal(validate(4),true)\n",
      )
      test(false)
      text = '运行 node --test tax.test.cjs，0 被错误地通过。\n[TANDEM:PASS]'
      break
    case '实现与自测':
      assert.ok(args.includes('workspace-write'))
      assert.ok(prompt.includes('0 被错误地通过'))
      writeFileSync('tax.cjs', 'module.exports = amount => amount > 0\n')
      test(true)
      text = '通过 0、-1 和 4 的验证。\n[TANDEM:PASS]'
      break
    case '独立审查':
      assert.equal(agent, 'dsh')
      assert.ok(prompt.includes('0 被错误地通过'))
      send({ type: 'tool_call', tool: 'read', input: { file: 'tax.cjs' } })
      send({ type: 'tool_result', result: readFileSync('tax.cjs', 'utf8') })
      text = '已检查实现，金额 0 必须拒绝。\n[TANDEM:PASS]'
      break
    case '集成验证':
      assert.ok(args.includes('read-only'))
      test(true)
      text = '重新执行 node --test tax.test.cjs，均通过。\n[TANDEM:PASS]'
      break
    default:
      text = 'ok'
  }
if (agent === 'codex') {
  send({ type: 'item.completed', item: { type: 'agent_message', text } })
  send({ type: 'turn.completed', usage: { output_tokens: 15 } })
} else if (agent === 'claude') {
  send({ type: 'result', subtype: 'success', result: text })
} else if (agent === 'dsh') send({ type: 'final', text })
else throw Error('No agent')
