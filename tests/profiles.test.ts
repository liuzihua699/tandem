import test from 'node:test'
import assert from 'node:assert/strict'
import { Engine } from '../src/main/engine.ts'
import { Store } from '../src/main/store.ts'
import { builtinBots, allBots } from '../src/shared/bots.ts'
import {
  execution,
  selectExecution,
  updateBinding,
  problemWithChoice,
  problemWithRoles,
} from '../src/shared/execution.ts'
import { blank, capture } from '../src/shared/templates.ts'
import { proposal } from '../src/shared/tickets.ts'
import { defaults, settingsSchema, requestSchema } from '../src/shared/types.ts'
import { createFlow, node, change } from '../src/shared/workflow.ts'

const project = { root: '.', name: '新品登记', goal: '校验商品编号' }
const sandbox = 'a8888888-aaaa-4444-9aaa-abcdef012345'
const source = 'b8888888-aaaa-4444-9aaa-abcdef012345'
const review = {
  id: 'team-review',
  name: '接口审查',
  role: '契约审查员',
  instructions: '核对响应字段的兼容性。',
}
const setup = () =>
  settingsSchema.parse({
    ...defaults,
    defaultAgent: 'claude',
    sandboxes: [{ id: sandbox, agent: 'pi', name: '专用 Pi', skills: [], servers: [] }],
    profiles: [{ id: 'quick', name: '快速反馈', agent: 'pi', sandbox, model: 'fast-1' }],
    defaultProfileId: 'quick',
    personas: [review],
    bots: [
      { ...review, id: 'qa', name: '支付审查', roleId: review.id },
      { ...review, id: 'oa', name: '订单审查', roleId: review.id, agent: 'qwen', model: 'plus' },
    ],
  })

test('角色和运行方式独立。工作台默认方案只影响跟随者的新分配', () => {
  const settings = setup()
  const cur = allBots(settings)
  assert.equal(cur.find(b => b.id === 'qa')?.sandbox, sandbox)
  assert.equal(cur.find(b => b.id === 'oa')?.agent, 'qwen')
  const w = createFlow(project, undefined, settings)
  const read = node(w, 'read')
  assert.equal(read.agent, 'pi')
  assert.equal(read.bot?.profile, '快速反馈')
  assert.equal(read.model, 'fast-1')
  assert.equal(read.sandbox, sandbox)
  settings.defaultProfileId = undefined
  settings.personas[0].instructions = '只核对空值边界。'
  assert.equal(allBots(settings).find(b => b.id === 'oa')?.instructions, '只核对空值边界。')
  assert.equal(builtinBots(settings)[0].agent, 'claude')
  assert.equal(node(createFlow(project, undefined, settings), 'read').agent, 'claude')
  assert.equal(read.agent, 'pi')
  assert.equal(read.bot?.role, '需求分析师')
  assert.equal(settings.bots[0].agent, undefined)
})

test('实际保存跟随默认的 Bot，角色与方案改动只更新库，失效关联不能悄悄切换', t => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const engine = new Engine(
    db,
    () => '',
    () => {},
  )
  const st = setup()
  st.sandboxes = []
  st.profiles[0].sandbox = undefined
  st.bots.push({ ...review, id: 'builtin-analysis', name: '分析', roleId: review.id, profileId: 'quick' })
  engine.settings(st)
  const old = createFlow(project, undefined, db.settings)
  const updated = db.settings
  updated.personas[0].instructions = '复查计价方式。'
  updated.profiles[0].model = 'fast-2'
  engine.settings(updated)
  const s = db.settings
  assert.equal(s.bots[0].agent, undefined)
  assert.equal(s.bots[2].model, 'fast-2')
  assert.equal(s.bots[2].instructions, '复查计价方式。')
  assert.equal(node(createFlow(project, undefined, s), 'read').model, 'fast-2')
  assert.equal(node(old, 'read').model, 'fast-1')
  assert.equal(node(old, 'read').bot?.instructions, review.instructions)
  assert.throws(() => engine.settings({ ...s, profiles: [] }), /方案/)
  assert.throws(() => engine.settings({ ...s, personas: [] }), /角色/)
})

const route = {
  id: source,
  name: '内部模型',
  agent: 'pi' as const,
  sandbox,
  mode: 'provider' as const,
  target: 'team',
  models: ['fast-1', 'fast-2'],
}
const withSource = () => {
  const input = setup()
  return settingsSchema.parse({
    ...input,
    sources: [route],
    profiles: [{ ...input.profiles[0], sourceId: source }],
  })
}

test('来源仅在对应 Agent 和环境生效。绑定、编排和对话保留引用，AI 不得通过拆分指定模型渠道', () => {
  const lib = withSource()
  const w = createFlow(project, undefined, lib)
  const read = node(w, 'read')
  assert.equal(read.bot?.sourceId, source)
  assert.equal(read.sourceId, source)
  const exported = capture(w, '我的流程', '')
  assert.equal(exported.steps.find(s => s.id === 'read')?.sourceId, source)
  assert.ok(!JSON.stringify(exported).includes('内部模型'))
  change(w, { type: 'assign', id: 'read', agent: 'codex' }, lib)
  assert.equal(read.sourceId, undefined)
  const assign = {
    type: 'assign',
    id: 'read',
    agent: 'pi',
    sandbox,
    sourceId: source,
    model: 'fast-1',
  } as const
  change(w, assign, lib)
  assert.equal(read.bot?.sourceId, source)
  const req = requestSchema.parse({
    cmd: 'newChat',
    data: { root: '', agent: 'pi', model: 'fast-1', sourceId: source, sandbox },
  })
  assert.ok(req.cmd === 'newChat' && req.data.sourceId === source)
  const [ticket] = proposal(
    JSON.stringify([
      {
        id: 'X',
        title: '调整列表',
        brief: '增加编号',
        criteria: ['可按编号检索'],
        sourceId: source,
        profileId: 'quick',
      },
    ]),
  )
  assert.equal(ticket.sourceId, undefined)
  assert.equal(ticket.profileId, undefined)
})

test('从常规 Codex 直达 Pi 沙箱；改单项解除方案关联但留下角色，跨环境清掉来源与模型', () => {
  const lib = withSource()
  const pi = selectExecution(lib, { agent: 'codex', model: 'foo' }, { sandbox })
  assert.equal(pi.agent, 'pi')
  assert.equal(pi.model, '')
  const set = selectExecution(lib, pi, { sourceId: source })
  assert.equal(set.model, 'fast-1')
  const current = allBots(lib)[0]
  const chosen = execution(lib, { bot: current })
  assert.equal(chosen.sourceId, source)
  const custom = updateBinding(current, selectExecution(lib, chosen, { model: 'fast-2' }))
  assert.equal(custom.bot?.profileId, undefined)
  assert.equal(custom.bot?.profile, undefined)
  assert.equal(custom.bot?.roleId, review.id)
  assert.equal(custom.bot?.sourceId, source)
  assert.equal(custom.model, 'fast-2')
  assert.equal(chosen.model, 'fast-1')
  const personal = selectExecution(lib, execution(lib, custom), { sandbox: undefined })
  assert.equal(personal.sandbox, undefined)
  assert.equal(personal.sourceId, undefined)
  assert.equal(personal.model, '')
  assert.equal(personal.agent, 'pi')
  assert.throws(() => selectExecution(lib, personal, { sourceId: source }), /不匹配/)
  assert.match(problemWithChoice(lib, { ...set, model: '--不可用' })!, /模型 ID/)
  assert.match(problemWithChoice(lib, { ...set, model: '  ' })!, /模型 ID/)
  assert.equal(problemWithChoice(lib, set), undefined)
  const broken = { review: { ...set, model: '' } }
  assert.match(problemWithRoles(lib, broken)!, /审查与复核.*模型 ID/)
  assert.equal(problemWithRoles(lib, broken, new Set(['build'])), undefined)
})

test('动态分工仅替换执行方案时保留用户的内置角色版本。按任务覆盖和按分工覆盖互不串用', () => {
  const lib = withSource()
  lib.personas.push({
    ...review,
    id: 'builtin-build',
    name: '交付开发',
    instructions: '先核对工单的状态机。',
  })
  const w = createFlow(project, blank(), lib)
  change(w, { type: 'add', phase: 0, title: '拆分', kind: 'plan', prompt: '' }, lib)
  const req = requestSchema.parse({
    cmd: 'change',
    flow: w.id,
    data: {
      type: 'plan',
      roles: { build: { agent: 'pi', sandbox, sourceId: source, profileId: 'quick', model: 'fast-2' } },
      tickets: [
        {
          id: 'A',
          title: '导入模板',
          brief: '下发模板',
          criteria: ['可下载'],
          strategy: 'reviewed',
          agent: 'qwen',
          model: 'plus',
        },
      ],
    },
  })
  assert.ok(req.cmd === 'change')
  change(w, req.data, lib)
  const build = node(w, 'A-build')
  assert.equal(build.bot?.roleId, 'builtin-build')
  assert.equal(build.bot?.instructions, '先核对工单的状态机。')
  assert.equal(build.agent, 'pi')
  assert.equal(build.model, 'fast-2')
  assert.equal(build.sourceId, source)
  assert.equal(build.sandbox, sandbox)
  assert.equal(node(w, 'A-review').agent, 'qwen')
  assert.equal(node(w, 'A-review').sourceId, undefined)
  lib.personas.at(-1)!.instructions = '后续版本'
  lib.profiles[0].model = 'other'
  assert.equal(build.model, 'fast-2')
  assert.equal(build.bot?.instructions, '先核对工单的状态机。')
})
