import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agents, botSchema, defaults, requestSchema, settingsSchema } from '../src/shared/types.ts'
import type { Agent, Bot, Trace } from '../src/shared/types.ts'
import { assignment, botOf, builtins, botList } from '../src/shared/bots.ts'
import {
  change,
  createFlow,
  executor,
  effectiveModel,
  begin,
  settle,
  node,
  summary,
  workState,
} from '../src/shared/workflow.ts'
import { blank, capture } from '../src/shared/templates.ts'
import { compose } from '../src/shared/prompts.ts'
import { catalog, packageSpec } from '../src/shared/catalog.ts'
import { Store } from '../src/main/store.ts'
import { Engine } from '../src/main/engine.ts'
import { Stream } from '../src/main/agents/stream.ts'
import { cliArgs, nativeCommand, makeCommand } from '../src/main/agents/process.ts'
import { parseModels, installArgs } from '../src/main/agents/install.ts'
import { dshModel, temporaryDshModel } from '../src/main/agents/dsh.ts'

const cr: Bot = {
  id: 'private-cr',
  name: '接口 CR',
  role: '接口审查员',
  instructions: 'review-only-instruction',
  agent: 'claude',
  model: 'sonnet',
  skill: 'code-review',
  profile: '快速审查',
}
const load = (s: string) => 'guide-content-for-' + s
const root = mkdtempSync(join(tmpdir(), 'tandem-workbench-'))
const project = { name: '独立需求', root, agent: 'codex' as const, goal: '本次的验收要求' }
test('迁移旧三种执行器配置时保留自定义路径和模型，为新增 Agent 分配独立默认值', () => {
  const config = settingsSchema.parse({
    ...defaults,
    profiles: undefined,
    bots: undefined,
    agents: {
      codex: { ...defaults.agents.codex, model: 'stored', executable: 'X:/custom.exe' },
      claude: defaults.agents.claude,
      dsh: defaults.agents.dsh,
    },
  })
  assert.equal(config.agents.codex.model, 'stored')
  assert.equal(config.agents.codex.executable, 'X:/custom.exe')
  assert.deepEqual(Object.keys(config.agents), agents)
  assert.deepEqual(config.bots, [])
  assert.deepEqual(config.profiles, [])
  config.agents.pi.executable = 'change'
  assert.equal(config.agents.gemini.executable, '')
  assert.ok(!settingsSchema.safeParse({ ...config, bots: [cr, cr] }).success)
  assert.ok(
    !settingsSchema.safeParse({
      ...config,
      profiles: [
        { id: 't', name: '方案', agent: 'pi', model: 'x' },
        { id: 't2', name: '方案', agent: 'codex', model: 'y' },
      ],
    }).success,
  )
})
test('内置 Bot 按职责选择，分配后冻结副本并在编排中保留，不带入需求历史', () => {
  const w = createFlow(project)
  const read = node(w, 'read')
  assert.equal(botOf(read).id, builtins.analysis.id)
  assert.equal(botOf(node(w, 'plan')).name, 'Plan')
  assert.equal(new Set(botList.map(b => b.id)).size, 8)
  const saved = structuredClone(cr)
  change(w, { type: 'assign', id: read.id, bot: saved, agent: 'pi', model: 'unexpected' })
  saved.instructions = 'changed'
  assert.equal(executor(w, read), 'claude')
  assert.equal(effectiveModel('claude', read, 'default'), 'sonnet')
  assert.equal(read.bot?.instructions, cr.instructions)
  const prompt = compose(w, read, 'q', load)
  assert.match(prompt, /review-only-instruction/)
  assert.match(prompt, /接口审查员/)
  begin(w, 'read', 'secret-user-question', 'run-1')
  settle(w, 'read', 'run-1', { status: 'success', text: 'private-result' })
  const template = capture(w, '流程', '')
  const fresh = createFlow(project, template)
  assert.deepEqual(node(fresh, 'read').bot, cr)
  assert.doesNotMatch(JSON.stringify(template), /secret-user-question|private-result|本次的验收要求/)
  change(w, { type: 'assign', id: 'read', agent: 'codex' })
  assert.equal(botOf(read).name, builtins.analysis.name)
  assert.equal(effectiveModel('codex', read, 'subsequent-default'), '')
  assert.equal(read.bot?.agent, 'codex')
  assert.deepEqual(node(fresh, 'read').bot, cr)
})
test('任务分工优先于单项 Bot。复核与验收只获得任务字段，不传其他角色的私有指令', () => {
  const w = createFlow(project, blank())
  change(w, { type: 'add', kind: 'plan', title: '计划', phase: 0, prompt: '' })
  change(w, { type: 'add', kind: 'verify', title: '交付验证', phase: 0, prompt: '', after: 'plan' })
  const build = {
    ...cr,
    id: 'builder',
    role: '开发',
    name: '开发专员',
    agent: 'pi' as const,
    model: 'fixture/code',
    instructions: 'developer-private',
    skill: 'implement' as const,
  }
  const testBot = { ...builtins.test, agent: 'codex' as const }
  const tickets = [
    {
      id: 'A',
      strategy: 'implementation' as const,
      title: 'A 接口',
      brief: '表单校验',
      criteria: ['不能为空'],
      after: [],
      bot: build,
    },
  ]
  change(w, {
    type: 'plan',
    tickets,
    roles: { test: { agent: 'codex', bot: testBot }, review: { agent: 'claude', bot: cr } },
  })
  assert.equal(executor(w, node(w, 'A-build')), 'pi')
  assert.equal(node(w, 'A-build').model, 'fixture/code')
  assert.equal(botOf(node(w, 'A-review')).name, cr.name)
  assert.equal(botOf(node(w, 'A-test')).name, builtins.test.name)
  for (const id of ['A-test', 'A-review', w.steps.find(n => n.kind === 'verify')!.id]) {
    const prompt = compose(w, node(w, id), 'check', load)
    assert.doesNotMatch(prompt, /developer-private|fixture\/code/)
    assert.match(prompt, /表单校验/)
  }
  assert.doesNotMatch(compose(w, node(w, 'A-build'), 'work', load), /review-only-instruction/)
  assert.match(compose(w, node(w, 'A-build'), 'work', load), /developer-private/)
  const preset = capture(w, '复用分工', '')
  assert.deepEqual(preset.steps.find(n => n.kind === 'plan')?.roles?.review?.bot, cr)
  assert.doesNotMatch(JSON.stringify(preset), /developer-private/)
})
test('工作台按可处理的节点显示失败、等待、运行、完成与空白编排', () => {
  const w = createFlow(project)
  assert.equal(summary(w).currentId, 'read')
  assert.equal(summary(w).owner, '需求分析')
  assert.equal(summary(w).state, 'ready')
  begin(w, 'read', 'q', 'r')
  assert.equal(summary(w).state, 'running')
  settle(w, 'read', 'r', { status: 'error', text: '', error: '失败' })
  assert.equal(summary(w).state, 'failed')
  begin(w, 'read', 'q', 'rr')
  settle(w, 'read', 'rr', { status: 'success', text: 'ok' })
  assert.equal(summary(w).state, 'attention')
  assert.equal(summary(w).owner, '我')
  assert.equal(workState(w).current?.id, 'meeting')
  for (const s of w.steps) s.status = 'done'
  assert.equal(summary(w).state, 'done')
  assert.equal(summary(w).total, summary(w).done)
  const empty = summary(createFlow(project, blank()))
  assert.equal(empty.currentId, undefined)
  assert.equal(empty.state, 'ready')
})
test('独立会话隔离目录、材料、历史和需求列表，删除只影响目标会话', () => {
  const db = new Store(':memory:')
  const engine = new Engine(db, load, () => {}, join(root, 'spaces'))
  try {
    const w = engine.create(project, [{ name: '材料', content: 'requirement-only-token' }])
    const a = engine.chat({ root: '', agent: 'claude', bot: cr, write: true })
    const b = engine.chat({ root: '', agent: 'pi' })
    assert.ok(existsSync(a.root))
    assert.notEqual(a.root, b.root)
    assert.equal(a.steps[0].write, false)
    begin(a, 'dialog', 'question-A', 'ra')
    settle(a, 'dialog', 'ra', { status: 'success', text: 'answer-A' })
    db.save(a)
    const one = compose(a, a.steps[0], 'next', load)
    const two = compose(b, b.steps[0], 'next', load)
    assert.match(one, /question-A/)
    assert.match(one, /answer-A/)
    assert.match(one, /review-only-instruction/)
    assert.doesNotMatch(one, /requirement-only-token|本次的验收要求/)
    assert.doesNotMatch(two, /question-A|answer-A|review-only-instruction|requirement-only-token/)
    assert.throws(() => capture(a, '错误模板', ''), /独立对话/)
    assert.throws(
      () => engine.change(a.id, { type: 'add', title: '其他节点', phase: 0, prompt: '' }),
      /独立对话/,
    )
    assert.throws(() => engine.renameChat(w.id, 'oops'), /独立对话/)
    engine.renameChat(a.id, '我的对话')
    const snap = engine.snapshot(a.id)
    assert.equal(snap.flow?.name, '我的对话')
    assert.equal(snap.chats.length, 2)
    assert.deepEqual(
      snap.summaries.map(row => row.id),
      [w.id],
    )
    engine.delete(a.id)
    assert.deepEqual(
      engine.snapshot().chats.map(row => row.id),
      [b.id],
    )
    assert.equal(db.get(w.id).materials[0].content, 'requirement-only-token')
  } finally {
    engine.dispose()
    db.close()
  }
})
test('保存 Bot 不会重启 CLI 探测。只有二进制配置实际改变才刷新该 Agent', () => {
  const db = new Store(':memory:')
  const e = new Engine(db, load, () => {})
  try {
    const v = structuredClone(defaults)
    v.bots = [cr]
    assert.deepEqual(e.settings(v), [])
    v.agents.pi.executable = 'D:/pi.cmd'
    assert.deepEqual(e.settings(v), ['pi'])
    assert.equal(e.snapshot().settings.bots[0].name, cr.name)
  } finally {
    e.dispose()
    db.close()
  }
})
test('安装限定到白名单和独立 npm 目录，禁止拼接命令或将凭据放入模型字段', () => {
  for (const a of agents) {
    const args = installArgs(a)
    assert.equal(args.at(-1), packageSpec(a))
    assert.ok(args.includes('--prefix') && !args.includes('-g'))
    assert.equal(args.includes('--ignore-scripts'), !catalog[a].scripts)
    assert.match(catalog[a].guide, /^https:\/\//)
  }
  assert.ok(
    !requestSchema.safeParse({ cmd: 'installAgent', agent: 'codex;unknown', host: 'native', distro: '' })
      .success,
  )
  assert.ok(!botSchema.safeParse({ ...cr, model: 'model --extra args' }).success)
  assert.ok(
    !requestSchema.safeParse({ cmd: 'newChat', data: { agent: 'codex', root: '', model: 'x&echo' } }).success,
  )
  if (process.platform === 'win32') assert.throws(() => nativeCommand('C:/cli.cmd', ['bad&arg']))
})
test('解析四家 CLI 提供的模型目录，过滤隐藏项、空白、诊断和不安全标志', () => {
  assert.deepEqual(
    parseModels(
      'codex',
      JSON.stringify({
        models: [
          { slug: 'valid' },
          { id: 'valid' },
          { id: 'foo', visibility: 'hide' },
          { id: 'foo --unsafe' },
        ],
      }),
    ),
    ['valid'],
  )
  assert.deepEqual(parseModels('pi', 'provider  model  context\nopenai  o3  200k\nacme test 16k'), [
    'openai/o3',
    'acme/test',
  ])
  assert.deepEqual(parseModels('opencode', 'ps/m1\nps/m1\n--foo/bar\nps/m2'), ['ps/m1', 'ps/m2'])
  assert.deepEqual(parseModels('gemini', 'auto (default)\ngemini-test (model)\n'), ['auto', 'gemini-test'])
})
test('DSH 覆盖文件按次隔离且退出清理，工程只读、可写分别使用明确权限', () => {
  const preset = temporaryDshModel('user/one')
  const another = temporaryDshModel('two')
  try {
    assert.notEqual(preset.path, another.path)
    assert.equal(JSON.parse(readFileSync(preset.path, 'utf8'))[0].config.provider, 'user')
    assert.equal(JSON.parse(readFileSync(another.path, 'utf8'))[0].config.provider, 'deepseek-official')
    assert.throws(() => dshModel('provider/'))
    assert.throws(() => dshModel('invalid?model'))
    const args = cliArgs('dsh', 'user/one', false, '', false, preset.path)
    assert.ok(args.includes('read-only') && args.includes(preset.path))
    const wsl = makeCommand(
      { agent: 'dsh', path: '/usr/bin/dsh', host: 'wsl', ok: true, version: '0.2' },
      root,
      args,
      15000,
    )
    assert.ok(wsl.args.some(s => s.includes('wslpath -au')))
    const legacy = {
      agent: 'dsh' as const,
      path: '/usr/bin/dsh',
      host: 'wsl' as const,
      ok: true,
      version: '0.2.0-rc.2',
      dshPermissionFlags: false,
    }
    const envCmd = makeCommand(legacy, root, args, 15000)
    assert.ok(envCmd.args.some(a => a.includes('export DSH_PERMISSION_MODE=read-only')))
    assert.ok(!envCmd.args.includes('--permission-mode') && !envCmd.args.includes('--approval-policy'))
    assert.match(envCmd.display || '', /^DSH_PERMISSION_MODE=read-only/)
    const native = makeCommand(
      { ...legacy, host: 'native', path: 'dsh.exe' },
      root,
      cliArgs('dsh', '', true),
      15000,
    )
    assert.equal(native.dshMode, 'workspace-write')
    assert.deepEqual(native.args, ['--profile', 'headless', '--json', '-'])
    assert.ok(cliArgs('dsh', '', true).includes('workspace-write'))
    assert.throws(() => cliArgs('dsh', 'configured', false))
  } finally {
    preset.dispose()
    another.dispose()
  }
  assert.ok(!existsSync(preset.path) && !existsSync(another.path))
})
test('真实工程保留 Gemini 的信任检查，独立目录默认限制工具，模型按 Agent 分派', () => {
  assert.ok(!cliArgs('gemini', '', false).includes('--skip-trust'))
  assert.ok(cliArgs('gemini', '', false, '', true).includes('--skip-trust'))
  assert.ok(cliArgs('pi', '', false, '1.0.2', true).includes('--no-tools'))
  assert.ok(cliArgs('opencode', '', false, 'v2.5.1').includes('--standalone'))
  assert.ok(!cliArgs('opencode', '', false, '1.3.0').includes('--standalone'))
  for (const a of agents.filter(a => a !== 'dsh')) {
    const args = cliArgs(a, 'acme/selected-1', false)
    assert.equal(args[args.indexOf('--model') + 1], 'acme/selected-1')
  }
  assert.equal(assignment(cr, 'pi', 'other').agent, 'claude')
})
test('新增执行器只接受带明确成功终态的回答，断流和错误不会推进流程', () => {
  const samples: [Agent, unknown[], unknown, unknown][] = [
    [
      'pi',
      [{ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }],
      { type: 'agent_end' },
      { type: 'error', message: 'failed' },
    ],
    [
      'gemini',
      [
        { type: 'message', role: 'assistant', content: 'o', delta: true },
        { type: 'message', role: 'assistant', content: 'k', delta: true },
      ],
      { type: 'result', status: 'success' },
      { type: 'result', status: 'error', error: { message: 'failed' } },
    ],
    [
      'opencode',
      [{ type: 'step_start' }, { type: 'text', part: { text: 'ok' } }],
      { type: 'step_finish', part: { reason: 'stop' } },
      { type: 'error', message: 'failed' },
    ],
    [
      'copilot',
      [{ type: 'assistant.message', data: { content: 'ok' } }],
      { type: 'session.idle' },
      { type: 'session.error', data: { message: 'failed' } },
    ],
    [
      'qwen',
      [{ type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } }],
      { type: 'result', subtype: 'success', result: 'ok' },
      { type: 'result', is_error: true, result: 'failed' },
    ],
  ]
  for (const [a, lines, finish, error] of samples) {
    const read = (extra: unknown[]) => {
      const events: Trace[] = []
      const stream = new Stream(a, t => events.push(t))
      for (const line of [...lines, ...extra]) stream.line(JSON.stringify(line))
      return stream.end(0)
    }
    assert.equal(read([]).status, 'error', a)
    assert.deepEqual(read([finish]), { status: 'success', text: 'ok' }, a)
    assert.equal(read([finish, error]).status, 'error', a)
  }
})
