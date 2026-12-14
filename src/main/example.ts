import { createFlow, change, begin, settle, node, output } from '../shared/workflow.ts'
import type { Step, Workflow, Trace, RunInfo, Ticket, Result } from '../shared/types.ts'
import { fourSteps } from '../shared/templates.ts'
import { compose, defaultsFor } from '../shared/prompts.ts'
import type { Job } from './agents/process.ts'
import type { Store } from './store.ts'

export const exampleTickets: Ticket[] = [
  {
    id: 'T1',
    strategy: 'implementation',
    covers: [1],
    files: ['src/claims/edit.ts'],
    title: '修改金额与重新提交',
    brief: '从编辑金额到重新送审完整走通，保留旧版本。',
    criteria: ['再次提交生成 v2 并进入待审核状态', '不能提交小于等于零的金额'],
    after: [],
  },
  {
    id: 'T2',
    strategy: 'implementation',
    covers: [2, 3],
    files: ['src/claims/callback.ts'],
    title: '隔离迟到的审批结果',
    brief: '回调检查业务单号与版本号，不能推进其他版本。',
    criteria: ['v1 迟到的通过通知不会改变 v2', '同一通知重复到达不重复处理'],
    after: ['T1'],
  },
  {
    id: 'T3',
    strategy: 'implementation',
    covers: [2],
    files: ['src/claims/history.ts'],
    title: '查看版本审批记录',
    brief: '在报销单详情中按版本展示金额变化与审批记录。',
    criteria: ['旧版的批复可查，并注明所属版本'],
    after: ['T1'],
  },
]
const sampleSpec = `# 报销单修改与重新审批

## 目标
员工能修正已提交的报销金额，审批结果只对其对应版本生效。

## 业务规则
1. 修改后需要重新提交，每次重新提交生成新版本。
2. 当前状态只接受同版本的审批结果。旧版结果保留在原版本历史中。
3. 相同回调只处理一次。缺少版本的回调不得改变当前状态。

## 关键场景
| 当前版本 | 收到的结果 | 预期 |
|---|---|---|
| v2 待审核 | v1 通过 | v2 仍待审核 |
| v2 待审核 | v2 通过 | v2 已通过 |
| v2 已通过 | 重复的 v2 通过 | 不重复通知 |

## 验收条件
- [ ] 重新提交修改后的有效金额，生成新版本并等待审核。
- [ ] 新版已提交，旧版此时获批，新版仍待审核。
- [ ] 当前版本通过后，只产生一次生效记录。

## 范围之外
本次不改变付款流程、审批人和费用科目。`

const parallelSpec = `# 给订单增加配送时段

客户可以在下单时选择送达时段。现有订单、旧版本客户端都应继续正常工作。

## 约定
接口使用 deliverySlot 字段，合法值为 morning 或 evening。数据库映射到可空列 delivery_slot。允许省略，其他值拒绝受理。

## 验收条件
- [ ] 传入约定的时段可创建订单，传入未知值时返回参数错误。
- [ ] 迁移后可读取旧订单，缺省时段不影响原来流程。
- [ ] 新订单选择的配送时段在详情页与创建时一致。`
const parallelTickets: Ticket[] = [
  {
    id: 'API',
    strategy: 'implementation',
    title: '实施接口 A',
    brief: '处理配送时段的输入、校验和输出，按照已约定的存储接口使用测试替身。',
    files: ['src/orders/create.ts', 'tests/orders.test.ts'],
    after: [],
    covers: [1],
    criteria: ['支持约定值，拒绝未知值', '缺省字段时保持原有行为'],
  },
  {
    id: 'DB',
    strategy: 'implementation',
    title: '调整表结构 B',
    brief: '扩展存储层，兼容历史订单。独立验证迁移的前向与回退行为。',
    files: ['db/014_delivery_slot.sql'],
    after: [],
    covers: [2],
    criteria: ['旧记录的数据和查询不受影响'],
  },
  {
    id: 'E2E',
    title: '接口与存储联调',
    brief: '验证订单从创建到读取的链路。',
    strategy: 'validation',
    after: ['API', 'DB'],
    covers: [1, 2, 3],
    criteria: ['新建订单时段能正确回读', '可读取未填写时段的旧订单'],
  },
]
function answer(w: Workflow, s: Step, user: string) {
  const turn = s.messages.slice(s.startIndex).filter(m => m.role === 'ai').length
  const t = w.tickets.find(t => t.id === s.ticket)
  if (w.demoScenario === 'parallel') {
    if (s.kind === 'spec') return parallelSpec
    if (s.kind === 'plan') return JSON.stringify({ tickets: parallelTickets }, null, 2)
    if (s.kind === 'sign') return '需核对存量数据和未指定时段时的兼容规则。'
    if (s.kind === 'review' && s.ticket === 'API' && !turn && !s.reworks)
      return '演练审查发现缺口。非法值已经测试，但旧客户端不传 deliverySlot 时也应创建成功。请补上这条兼容性测试，并重新检查。项目文件保持不变。\n[TANDEM:CHANGES]'
    if (s.kind === 'build' && s.ticket === 'API' && turn)
      return '演练返修完成。按审查意见补充了旧客户端省略 deliverySlot 的场景，并重新检查了合法值和非法值。没有运行真实测试或修改文件。\n[TANDEM:PASS]'
    if (s.kind === 'verify')
      return '演练联调 · 两项变更都已模拟合入。选择 morning 可回读同一时段，未知时段被拒绝，未填写时段的旧订单仍可查看。没有运行真实测试。\n[TANDEM:PASS]'
    if (s.kind === 'accept') return '请核对接口取值、旧数据兼容与新订单回读结果。'
  }
  switch (s.kind) {
    case 'repository':
      return '## 演练仓库\n审批服务负责版本校验，回调携带单号和版本。这里是本地示例，未读取你的工程。'
    case 'document':
      return (
        '## ' +
        s.document?.name +
        '\n\n演练示例。针对审批回调，按单号和版本匹配，保留旧记录，验证乱序与重复通知。'
      )
    case 'read':
      return '## 文档中的现状\n员工需要修改已提交报销单的金额。审批通知包含单号和版本号。\n\n**待澄清**\n- 修改金额后是否必须重新送审？\n- 历史审批结果晚到时，按哪一版处理？'
    case 'meeting':
      return '会议要点建议保留金额修改、重新提交和新旧审批版本的处理规则。'
    case 'ask':
      return turn
        ? '明白了。修改金额后需要重新提交，审批人应看到最新版本。\n\n还有一个值得验证的边界情况：旧版的通知可能比新版的提交更晚。可以进入反问环节了。'
        : '我读完了需求文档和会议笔记。还有一条规则需要你确认。\n\n**报销单提交后还能修改金额吗？**\n\n建议允许修改，但改完必须重新提交审核，避免审批人看到的金额与实际金额不一致。'
    case 'challenge':
      return /重复/.test(user)
        ? '同一版本的相同回调只能处理一次。再次收到时保留当前状态，不能重复通知。'
        : '新版仍然是**待审核**。\n\n假设员工将 v1 的 100 元改成 v2 的 120 元，v1 通过只能更新旧版记录。若直接把 v2 标为通过，就等于批准了一个未审核过的金额。\n\n建议把这条边界场景写进 Spec。'
    case 'spec':
      return sampleSpec
    case 'sign':
      return '建议确认旧版审批是否保留记录，以及重复通知的处理规则。明确后再签署。'
    case 'plan':
      return JSON.stringify({ tickets: exampleTickets }, null, 2)
    case 'test':
      return (
        '演练记录 · ' +
        t?.title +
        '\n\n模拟的失败断言：' +
        t?.criteria[0] +
        '。\n\n未运行外部命令。\n[TANDEM:PASS]'
      )
    case 'build':
      return (
        '演练记录 · ' +
        t?.title +
        '\n\n按以下条件模拟完成实现：\n' +
        t?.criteria.map(c => '- ' + c).join('\n') +
        '\n\n没有更改磁盘文件。\n[TANDEM:PASS]'
      )
    case 'review':
      return '演练记录 · 已核对当前任务的条件与模拟结果。可以在「产出」中退回修改。\n[TANDEM:PASS]'
    case 'verify':
      return '演练验证完成。\n\n- 新版重新提交后待审核\n- 旧版批复不会改变新版\n- 重复回调不会再次生效\n\n演练不包含真实项目测试。\n[TANDEM:PASS]'
    case 'accept':
      return '请逐条核对金额修改、版本隔离与通知幂等的结果，再确认交付。'
    default:
      return (
        (s.title.startsWith('协作 · ')
          ? '模拟协作回复 · ' + s.title + '\n\n已接收提问，请对照产出中的边界条件和验证证据复核。'
          : '演练节点 · ' + s.title + '\n\n已接收指令。演练不会调用真实模型或改动文件。') +
        (s.mode === 'check' ? '\n[TANDEM:PASS]' : '')
      )
  }
}
export function demoJob(w: Workflow, s: Step, user: string, emit: (event: Trace) => void): Job {
  let stop = () => {}
  const result = new Promise<Result>(resolve => {
    const status = (title: string, detail?: string) =>
      emit({ at: Date.now(), kind: 'status', title: '演练 · ' + title, detail })
    const one = setTimeout(
      () => status('载入前置节点', s.deps.map(d => node(w, d).title).join('\n') || '示例需求'),
      180,
    )
    const two = setTimeout(() => status('读取步骤指令', s.skill || s.title), 490)
    const three = setTimeout(
      () => resolve({ status: 'success', text: answer(w, s, user) }),
      w.demoScenario === 'parallel' ? 1850 : 920,
    )
    stop = () => {
      ;[one, two, three].forEach(clearTimeout)
      resolve({ status: 'cancelled', text: '', error: '演练已停止' })
    }
  })
  return { result, cancel: () => stop() }
}

export function example(db: Store, load: Parameters<typeof compose>[3], scenario?: 'parallel') {
  const parallel = scenario === 'parallel'
  const graph = fourSteps()
  if (parallel) {
    graph.name = '并行交付示例'
    graph.stages = ['需求与范围', '并行实施', '联合验收']
    graph.taskPhase = 1
    graph.steps = graph.steps.filter(s => ['spec', 'sign', 'plan', 'accept'].includes(s.kind))
    for (const n of graph.steps) {
      n.phase = n.kind === 'accept' ? 2 : 0
      if (n.kind === 'spec') n.deps = []
      if (n.kind === 'accept') n.deps = ['plan']
    }
  }
  const w = createFlow(
    parallel
      ? {
          name: '订单配送时段 · 并行交付演练',
          root: '',
          agent: 'codex',
          goal: '支持下单时选择配送时段，同时兼容旧订单与旧客户端。',
        }
      : {
          name: '报销单审批改版',
          root: '',
          agent: 'codex',
          goal: '让员工可以修改报销金额，处理不同版本的审批结果。',
        },
    graph,
  )
  w.demo = true
  if (parallel) {
    w.demoScenario = 'parallel'
    change(w, {
      type: 'material',
      name: '配送时段需求.md',
      phase: 0,
      content:
        '新增配送时段 morning、evening。兼容未填写时段的旧客户端和旧订单。接口和存储已约定映射，可以独立开发。',
    })
    seed('spec')
    change(w, { type: 'approve', id: 'spec' })
    change(w, { type: 'approve', id: 'sign', text: '演练签署 · 兼容要求已确认。' })
    seed('plan')
    change(w, { type: 'plan', tickets: parallelTickets, isolated: true, reworkLimit: 1 })
    db.save(w)
    return w
  }
  change(w, {
    type: 'material',
    name: '报销单需求.md',
    content: '员工可能在提交后发现报销金额错误。希望在原报销单上修改金额，财务需要保留完整的变更记录。',
  })
  change(w, {
    type: 'material',
    name: '审批接口说明.md',
    content: '每条审批结果携带报销单号、版本号与审批状态。不同版本的通知可能乱序或多次送达。',
  })
  function seed(id: string) {
    const s = node(w, id)
    const run: RunInfo = {
      id: crypto.randomUUID(),
      flow: w.id,
      node: id,
      title: s.title,
      agent: 'demo',
      model: '',
      host: '本地',
      command: '内置示例 · 无外部调用',
      start: Date.now(),
      status: 'running',
    }
    const user = defaultsFor[s.kind]
    const prompt = compose(w, s, user, load)
    begin(w, id, user, run.id)
    db.start(w, run, prompt)
    db.append(run.id, {
      at: run.start,
      kind: 'status',
      title: '演练 · 读取节点上下文',
      detail: s.deps.map(k => output(node(w, k))).join('\n') || w.goal,
    })
    db.append(run.id, { at: run.start, kind: 'status', title: '演练 · 载入技能', detail: s.skill })
    const text = answer(w, s, user)
    settle(w, id, run.id, { text, status: 'success' })
    db.append(run.id, { at: Date.now(), kind: 'output', title: '演练 · 示例回答', detail: text })
    run.status = 'success'
    run.end = Date.now()
    db.finish(w, run)
  }
  seed('read')
  seed('repository')
  change(w, {
    type: 'approve',
    id: 'meeting',
    text: '产品希望员工在原单据上修正金额，不需要重新填写整张单。修改动作需要保留记录。',
  })
  seed('ask')
  return w
}
