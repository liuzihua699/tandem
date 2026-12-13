import type {
  Workflow,
  Blueprint,
  Step,
  Runner,
  Kind,
  Ticket,
  Phase,
  ProjectInput,
  Skill,
  Action,
  Result,
  RunInfo,
  Roles,
  Summary,
} from './types.ts'
import { phases } from './types.ts'
import { botOf, assignment } from './bots.ts'
import { fourSteps, parseTemplate, collapseTasks, uniqueKinds } from './templates.ts'
import { validatePlan, formatPlan, pipeline, development, validateCoverage } from './tickets.ts'

const uid = () => crypto.randomUUID()
const now = () => Date.now()
export const latest = (s: Step) => s.revisions.at(-1)
// A new plan may reuse the human-readable ticket id. Run membership is established by its actual messages.
export function ownsRun(s: Step, run: { node: string; id: string }) {
  return s.id === run.node && (s.runId === run.id || s.messages.some(m => m.runId === run.id))
}
export const output = (s: Step) => (s.stale ? '' : (latest(s)?.content ?? ''))
export const isManual = (s: Step) => ['manual', 'meeting', 'sign', 'accept'].includes(s.kind)
export const isWrite = (s: Step) => s.kind === 'test' || s.kind === 'build' || !!s.write
export const executor = (w: Workflow, s: Step): Runner =>
  w.demo ? 'demo' : (s.bot?.agent ?? s.agent ?? w.agent)
export const effectiveModel = (a: Runner, s: Step, model: string) =>
  a === 'demo' ? '' : s.bot?.model || s.model || model
export const isDialog = (s: Step) => s.kind === 'ask' || s.kind === 'challenge'
export function step(
  id: string,
  title: string,
  kind: Kind,
  phase: Phase,
  deps: string[],
  skill?: Skill,
): Step {
  return {
    id,
    title,
    kind,
    phase,
    deps,
    skill,
    prompt: '',
    status: 'idle',
    messages: [],
    revisions: [],
    startIndex: 0,
    updated: now(),
  }
}
export function createFlow(input: ProjectInput, template: Blueprint = fourSteps()): Workflow {
  const graph = parseTemplate(template)
  return {
    stages: graph.stages,
    taskPhase: graph.taskPhase,
    origin: graph.name,
    ...input,
    id: uid(),
    demo: false,
    auto: false,
    writeAllowed: false,
    created: now(),
    updated: now(),
    checks: [],
    materials: [],
    tickets: [],
    archived: [],
    steps: graph.steps.map(n => ({ ...step(n.id, n.title, n.kind, n.phase, n.deps), ...n })),
  }
}
export const stagesOf = (w: Workflow): readonly string[] => w.stages ?? phases
export const taskPhaseOf = (w: Workflow) => {
  const plan = w.steps.find(n => n.kind === 'plan')
  return plan ? (w.taskPhase ?? (w.stages ? plan.phase : 2)) : undefined
}
export const consumesMaterials = (s: Step) =>
  s.materials ?? ['custom', 'read', 'ask', 'challenge', 'spec', 'sign'].includes(s.kind)
export const receives = (s: Step, phase?: Phase) =>
  phase === undefined ? consumesMaterials(s) : s.phase === phase && s.materials !== false
export const materialsFor = (w: Workflow, s: Step) => w.materials.filter(m => receives(s, m.phase))
export function upstream(w: Workflow, s: Step, visible = false) {
  const deps = (n?: Step) => n?.deps.filter(id => !visible || n.inputs?.[id] !== 'order') ?? []
  const ids = new Set(deps(s))
  const byId = new Map(w.steps.map(n => [n.id, n]))
  for (const id of ids) for (const d of deps(byId.get(id))) ids.add(d)
  return w.steps.filter(n => ids.has(n.id))
}
export function linkedSpec(w: Workflow, s: Step, visible = false) {
  return upstream(w, s, visible).find(n => n.kind === 'spec')
}
export function node(w: Workflow, id: string) {
  const s = w.steps.find(n => n.id === id)
  if (!s) throw Error('节点已变更，请重新选择节点')
  return s
}
export function workState(w: Workflow) {
  const complete = !!w.steps.length && w.steps.every(s => s.status === 'done')
  const active = w.steps.filter(s => s.status !== 'done' && !blockers(w, s).length)
  const running = active.find(s => s.status === 'running')
  const failure = active.find(s => s.status === 'error' || s.status === 'cancelled')
  const waiting = active.find(s => s.status === 'waiting' || (s.status === 'idle' && (s.merge || s.feedback)))
  const manual = active.find(s => isManual(s) || s.kind === 'challenge')
  const current = failure || waiting || running || active[0] || w.steps.at(-1)
  const consulting = w.exchanges?.some(q => q.status === 'running')
  const state: Summary['state'] = failure
    ? 'failed'
    : waiting && !w.chat
      ? 'attention'
      : running || consulting || w.auto
        ? 'running'
        : complete
          ? 'done'
          : manual && manual === current
            ? 'attention'
            : 'ready'
  return { state, current }
}
export const summary = (w: Workflow): Summary => {
  const { state, current } = workState(w)
  return {
    state,
    chat: !!w.chat,
    stage: current ? stagesOf(w)[current.phase] : undefined,
    current: current?.title,
    currentId: current?.id,
    owner: current ? (isManual(current) ? '我' : botOf(current).name) : undefined,
    id: w.id,
    name: w.name,
    root: w.root,
    updated: w.updated,
    demo: w.demo,
    auto: w.auto,
    total: w.steps.length,
    done: w.steps.filter(n => n.status === 'done').length,
    running:
      w.steps.filter(n => n.status === 'running').length +
      (w.exchanges?.filter(q => q.status === 'running').length ?? 0),
    stages: stagesOf(w),
  }
}
export function blockers(w: Workflow, s: Step) {
  return s.deps.map(id => node(w, id)).filter(d => d.status !== 'done')
}
export function branch(w: Workflow, id: string) {
  const seen = new Set([id])
  for (let count = 0; count < seen.size;) {
    count = seen.size
    for (const s of w.steps) if (s.deps.some(k => seen.has(k))) seen.add(s.id)
  }
  return w.steps.filter(s => seen.has(s.id))
}
export function invalidated(w: Workflow, id: string) {
  return branch(w, id).filter(s => s.status !== 'idle' || !!output(s))
}
function reset(w: Workflow, id: string, reason: string, keep = false) {
  resetSteps(w, branch(w, id), reason, keep ? id : undefined)
}
export function inputDependents(w: Workflow, goal = false, phase?: Phase) {
  const affected = new Set(w.steps.filter(n => goal || receives(n, phase)))
  for (const n of affected) for (const next of w.steps) if (next.deps.includes(n.id)) affected.add(next)
  return [...affected]
}
function resetSteps(w: Workflow, impacted: Step[], reason: string, keepId?: string) {
  if ([...impacted].some(s => s.status === 'running')) throw Error('相关节点运行中，请先停止')
  w.auto = false
  // Preserve the reviewed working copy for rework. A new upstream baseline needs a fresh checkout.
  for (const m of impacted.filter(n => n.merge && n.space)) {
    const entry = impacted.find(n => n.ticket === m.ticket && n.kind === 'test')
    if (m.status !== 'done' && (!entry || entry.id === keepId)) continue
    const space = uid()
    for (const step of w.steps)
      if (step.ticket === m.ticket) {
        step.space = space
        step.reviewed = undefined
      }
  }
  if (impacted.some(n => n.kind === 'accept')) w.checks = []
  for (const s of impacted) {
    if (s.id === 'sign') w.signed = undefined
    const self = s.id === keepId
    if (s.status !== 'idle' || s.messages.length) {
      notice(s, self ? '重新打开 · ' + reason : '待重新执行 · ' + reason)
      if (!self) {
        s.startIndex = s.messages.length
        s.stale = true
        s.feedback = undefined
      }
    }
    s.status = self && output(s) && !isWrite(s) && !needsVerdict(s) ? 'waiting' : 'idle'
    if (self && s.status === 'idle' && s.revisions.length) s.stale = true
    s.lastError = undefined
    s.proofIssue = undefined
    if (s.kind === 'review') s.reviewed = undefined
    s.updated = now()
  }
}
export function ready(w: Workflow) {
  return w.steps.filter(s => s.status === 'idle' && !blockers(w, s).length)
}
function requireReady(w: Workflow, s: Step) {
  const blocked = blockers(w, s)
  if (blocked.length) throw Error('需要先完成前置节点：' + blocked.map(s => s.title).join('、'))
  if (s.status === 'running') throw Error('节点正在运行')
  if (s.status === 'done') throw Error('请先重新打开这个节点')
}
export function notice(s: Step, text: string) {
  s.messages.push({ id: uid(), at: now(), role: 'notice', text })
}
export function record(s: Step, content: string, by: Runner | 'human', runId?: string) {
  s.stale = false
  s.feedback = undefined
  s.lastError = undefined
  s.updated = now()
  s.revisions.push({ id: uid(), at: s.updated, content, by, runId })
}
export function begin(w: Workflow, id: string, user: string, runId: string) {
  const s = node(w, id)
  requireReady(w, s)
  if (!user.trim()) throw Error(s.kind === 'challenge' ? '请输入你要反问的场景' : '请填写内容')
  if (isWrite(s) && !w.demo && !w.writeAllowed) throw Error('请先授权在项目目录写入')
  checkSignature(w, s)
  if (s.merge) throw Error('请先预览工作区差异，再确认合入')
  s.runId = runId
  s.proofIssue = undefined
  s.status = 'running'
  s.lastError = undefined
  s.messages.push({ id: uid(), at: now(), role: 'human', text: user, runId })
  w.updated = s.updated = now()
}
function checkSignature(w: Workflow, s: Step) {
  const signer = upstream(w, s).find(n => n.kind === 'sign')
  const spec = signer && linkedSpec(w, signer)
  if (spec && (!w.signed || latest(spec)?.id !== w.signed)) throw Error('需确认当前版本的 Spec')
}
export const needsVerdict = (s: Step) =>
  ['test', 'build', 'review', 'verify'].includes(s.kind) || (s.kind === 'custom' && s.mode === 'check')
export function verdict(text: string) {
  return text.trim().match(/\[TANDEM:(PASS|CHANGES|BLOCKED)\]\s*$/)?.[1]
}
export const displayText = (text: string) => text.replace(/\s*\[TANDEM:(PASS|CHANGES|BLOCKED)\]\s*$/, '')
export const proofRequired = (w: Workflow, s: Step) =>
  !!w.requireToolTrace &&
  !w.demo &&
  needsVerdict(s) &&
  (!!s.ticket || upstream(w, s).some(n => n.kind === 'plan'))
export function settle(w: Workflow, id: string, runId: string, r: Result, evidence?: RunInfo['evidence']) {
  const s = node(w, id)
  if (s.runId !== runId || s.status !== 'running') return
  s.runId = undefined
  w.updated = s.updated = now()
  if (r.status !== 'success' || !r.text.trim()) {
    s.status = r.status === 'cancelled' ? 'cancelled' : 'error'
    s.lastError = r.error || (s.status === 'cancelled' ? '已停止' : 'Agent 没有返回有效内容')
    notice(s, s.lastError)
    w.auto = false
    return
  }
  const agent = executor(w, s)
  s.messages.push({ id: uid(), at: now(), role: 'ai', text: r.text, agent, runId })
  if (!isManual(s)) record(s, r.text, agent, runId)
  const decision = verdict(r.text)
  if (needsVerdict(s) && (decision === 'PASS' || decision === 'CHANGES')) {
    if (!displayText(r.text).trim()) s.proofIssue = '只有结论，缺少证据或修改意见。请补充依据并重新执行。'
    else if (proofRequired(w, s) && !evidence?.results)
      s.proofIssue = '本次未收到 CLI 的工具结果，流程已暂停。请核对动向并重新执行。'
    if (s.proofIssue) notice(s, s.proofIssue)
  }
  const pass = decision === 'PASS' && !s.proofIssue
  s.status =
    s.kind === 'read' || (s.kind === 'custom' && s.mode === 'auto') || (needsVerdict(s) && pass)
      ? 'done'
      : 'waiting'
  if (s.status === 'done') s.feedback = undefined
  if (needsVerdict(s) && !pass) {
    const reason = displayText(r.text).trim()
    const limit = w.reworkLimit ?? 0
    if (
      !s.proofIssue &&
      w.auto &&
      w.isolated &&
      s.space &&
      s.kind === 'review' &&
      s.ticket &&
      verdict(r.text) === 'CHANGES' &&
      reason &&
      reason.length <= 150000 &&
      (s.reworks ?? 0) < limit &&
      (w.demo || w.writeAllowed)
    ) {
      const build = w.steps.find(
        n => n.kind === 'build' && n.space === s.space && n.status === 'done' && s.deps.includes(n.id),
      )
      const affected = build ? branch(w, build.id) : []
      if (build && !affected.some(n => n.status === 'running' || (n.status === 'done' && n !== build))) {
        const count = (s.reworks ?? 0) + 1
        const label = '审查退回 · ' + s.ticket + ' 第 ' + count + ' / ' + limit + ' 次'
        resetSteps(w, affected, label, build.id)
        build.feedback = reason
        s.reworks = count
        notice(build, label + '\n' + reason)
        notice(s, '已交给同一任务的实现节点返修，通过后将重新审查。')
        ;(w.exchanges ??= []).push({
          id: runId,
          revision: true,
          from: s.id,
          to: build.id,
          fromInstance: s.instanceId,
          toInstance: build.instanceId,
          fromTitle: s.title,
          toTitle: build.title,
          question: label,
          reply: reason,
          at: now(),
          agent,
          model: s.model ?? '',
          status: 'success',
        })
        w.auto = true
        return
      }
    }
    w.auto = false
  }
}
export const specItems = (s?: Step) =>
  s ? [...output(s).matchAll(/^\s*[-*+]\s*\[[ xX]\]\s+(.+)$/gm)].map(m => m[1].trim()) : []
export function finishMerge(w: Workflow, id: string, files: string[]) {
  const s = node(w, id)
  requireReady(w, s)
  if (!s.merge || !s.space) throw Error('请选择有效的合入节点')
  record(
    s,
    files.length
      ? '已确认合入 ' + files.length + ' 个文件\n\n' + files.map(f => '- ' + f).join('\n')
      : '已核对，无需合入文件',
    'human',
  )
  s.status = 'done'
  w.updated = Date.now()
  notice(s, '已核对并合入')
}
function installPlan(
  w: Workflow,
  list: Ticket[],
  isolated = false,
  reworkLimit = 0,
  requireToolTrace = false,
  roles?: Roles,
) {
  const anchor = node(w, 'plan')
  requireReady(w, anchor)
  checkSignature(w, anchor)
  const assignments = roles ?? anchor.roles
  const taskPhase = taskPhaseOf(w) ?? anchor.phase
  const tickets = validatePlan(list)
  validateCoverage(tickets, specItems(linkedSpec(w, anchor)).length)
  const prev = w.steps.filter(s => s.ticket)
  if (prev.some(s => s.status === 'running')) throw Error('任务仍在执行')
  const exit = (id: string) =>
    id +
    '-' +
    pipeline(
      tickets.find(t => t.id === id)!,
      isolated,
    ).at(-1)
  const group = tickets.flatMap(t => {
    const space = isolated && development(t) ? uid() : undefined
    let deps = t.after.length ? t.after.map(exit) : [anchor.id]
    return pipeline(t, isolated).map(part => {
      const id = t.id + '-' + part
      let n: Step
      switch (part) {
        case 'test':
          n = step(id, '编写失败测试', 'test', taskPhase, deps, 'tdd')
          break
        case 'build':
          n = step(id, '实现与自测', 'build', taskPhase, deps, 'implement')
          break
        case 'review':
          n =
            t.strategy === 'research'
              ? {
                  ...step(id, '复核调研结论', 'custom', taskPhase, deps, 'code-review'),
                  mode: 'check',
                  prompt: '独立检查调研结论的依据和遗漏，逐项核对任务条件，禁止写入。',
                }
              : step(id, '独立审查', 'review', taskPhase, deps, 'code-review')
          break
        case 'research':
          n = {
            ...step(id, '调研与分析', 'custom', taskPhase, deps, 'domain-modeling'),
            mode: 'check',
            prompt: '只读调查当前任务，列出证据、结论、缺口与建议。',
          }
          break
        case 'verify':
          n = step(id, '独立验证', 'verify', taskPhase, deps, 'tdd')
          break
        case 'merge':
          n = { ...step(id, '核对并合入', 'manual', taskPhase, deps), merge: true }
          break
        default:
          throw Error('未知任务类型')
      }
      n.required = [...deps]
      deps = [id]
      const binding = part === 'merge' ? undefined : (assignments?.[part] ?? t)
      return {
        ...n,
        space,
        instanceId: uid(),
        ...assignment(binding?.bot, binding?.agent, binding?.model),
        ticket: t.id,
      }
    })
  })
  const base = collapseTasks(w)
  if (group.length + base.length > 180) throw Error('任务展开后超过 180 个节点，请减少拆分数量')
  const used = new Set(base.map(n => n.id))
  if (group.some(n => used.has(n.id))) throw Error('任务与已有节点编号冲突，请更换任务编号')
  const leaves = tickets.filter(t => !tickets.some(q => q.after.includes(t.id))).map(t => exit(t.id))
  for (const n of base) {
    if (n.deps.includes(anchor.id)) {
      n.deps = n.deps.flatMap(d => (d === anchor.id ? leaves : [d]))
      if (n.inputs?.[anchor.id]) {
        for (const id of leaves) n.inputs[id] = n.inputs[anchor.id]
        delete n.inputs[anchor.id]
      }
    }
    const original = node(w, n.id)
    original.required = n.deps.filter(d => leaves.includes(d))
    original.deps = n.deps
    original.inputs = n.inputs
    original.links = undefined
  }
  w.archived.push(...prev.filter(s => s.messages.length || s.revisions.length))
  w.steps = w.steps.filter(s => !s.ticket)
  w.steps.splice(w.steps.indexOf(anchor) + 1, 0, ...group)
  anchor.roles = assignments
  w.tickets = tickets
  w.isolated = isolated
  w.requireToolTrace = requireToolTrace
  w.reworkLimit = isolated ? Math.min(2, Math.max(0, reworkLimit)) : 0
  w.writeAllowed = false
  record(anchor, formatPlan(tickets), 'human')
  anchor.status = 'done'
  notice(anchor, '已确认 ' + tickets.length + ' 项任务，生成 ' + group.length + ' 个执行节点')
  w.checks = []
}
export function change(w: Workflow, op: Action) {
  if (
    ['stages', 'add', 'remove', 'configure', 'connect', 'route', 'plan'].includes(op.type) &&
    (w.steps.some(n => n.status === 'running') || w.exchanges?.some(n => n.status === 'running'))
  )
    throw Error('有节点正在运行，请先暂停并等待运行结束再修改编排')
  w.updated = now()
  switch (op.type) {
    case 'stages': {
      const old = stagesOf(w)
      const next = op.stages.map(n => n.name.trim())
      const map = new Map<number, number>()
      if (!next.length || next.some(n => !n) || new Set(next).size !== next.length)
        throw Error('请填写不重复的阶段名称')
      op.stages.forEach(({ from }, i) => {
        if (from === undefined) return
        if (!old[from] || map.has(from)) throw Error('阶段已变更，请重新排序')
        map.set(from, i)
      })
      const target = (i: number) => map.get(i) ?? Math.min(i, next.length - 1)
      const tasks = taskPhaseOf(w)
      if (op.taskPhase !== undefined && !next[op.taskPhase]) throw Error('任务阶段不存在')
      w.taskPhase = op.taskPhase ?? (tasks === undefined ? undefined : target(tasks))
      const moved = new Set<Step>()
      for (const n of w.steps) {
        const phase = n.ticket && w.taskPhase !== undefined ? w.taskPhase : target(n.phase)
        if (!map.has(n.phase) || map.get(n.phase) !== phase) n.position = undefined
        if (
          n.materials !== false &&
          w.materials.some(
            m => m.phase !== undefined && (m.phase === n.phase) !== (target(m.phase) === phase),
          )
        )
          for (const step of branch(w, n.id)) moved.add(step)
        n.phase = phase
      }
      if (moved.size) resetSteps(w, [...moved], '阶段资料范围已改变')
      for (const m of w.materials) if (m.phase !== undefined) m.phase = target(m.phase)
      w.stages = next
      break
    }
    case 'check': {
      requireReady(w, node(w, 'accept'))
      if (!checklist(w).some(c => c.key === op.key)) throw Error('验收条款已改变')
      w.checks = w.checks.filter(k => k !== op.key)
      if (op.value) w.checks.push(op.key)
      break
    }
    case 'auto':
      w.auto = op.enabled
      break
    case 'project':
      if (w.steps.some(s => s.status === 'running')) throw Error('请等待执行完成再修改流程配置')
      if (w.goal !== op.goal) resetSteps(w, inputDependents(w, true), '目标已调整')
      if (w.agent !== op.agent) for (const s of w.steps) if (!s.agent) s.model = undefined
      Object.assign(w, { name: op.name, goal: op.goal, agent: op.agent })
      break
    case 'material':
    case 'materials': {
      const items = op.type === 'material' ? [op] : op.items
      if (items.some(item => !item.content.trim())) throw Error('资料不能为空')
      if ([...w.materials, ...items].reduce((a, m) => a + m.content.length, 0) > 420000)
        throw Error('本流程文档已达上限，请拆分需求')
      if (op.phase !== undefined && !stagesOf(w)[op.phase]) throw Error('目标阶段不存在')
      resetSteps(w, inputDependents(w, false, op.phase), '需求资料已变更')
      for (const item of items)
        w.materials.push({ id: uid(), at: now(), name: item.name, content: item.content, phase: op.phase })
      break
    }
    case 'removeMaterial':
      if (!w.materials.some(m => m.id === op.id)) throw Error('未找到资料')
      resetSteps(w, inputDependents(w, false, w.materials.find(m => m.id === op.id)?.phase), '已移除需求资料')
      w.materials = w.materials.filter(m => m.id !== op.id)
      break
    case 'layout':
      for (const s of w.steps) {
        if (op.phase !== undefined && s.phase !== op.phase) continue
        if (!op.positions || op.positions[s.id]) s.position = op.positions?.[s.id]
      }
      break
    case 'assign': {
      const s = node(w, op.id)
      if (s.status === 'running') throw Error('正在运行，暂不能切换 Agent')
      for (const item of w.steps)
        if (
          item === s ||
          (op.sameKind &&
            s.ticket &&
            item.kind === s.kind &&
            item.status !== 'running' &&
            item.status !== 'done')
        ) {
          Object.assign(item, assignment(op.bot, op.agent, op.model))
        }
      break
    }
    case 'configure': {
      const s = node(w, op.id)
      if (s.merge) throw Error('合入节点由任务计划管理')
      if (
        s.ticket &&
        ((op.kind && op.kind !== s.kind) ||
          (op.mode && op.mode !== s.mode) ||
          (op.write && s.kind === 'custom'))
      )
        throw Error('请在计划中调整任务类型')
      const kind = op.kind ?? s.kind
      if (kind === 'plan' && op.roles) s.roles = op.roles
      if (kind !== s.kind && !['manual', 'custom'].includes(s.kind)) throw Error('请通过新增节点选择其他类型')
      const phase = op.phase ?? s.phase
      if (!stagesOf(w)[phase]) throw Error('阶段不存在')
      const write = ['custom', 'verify'].includes(kind) && !!op.write
      const mode = kind === 'custom' ? (op.mode ?? s.mode) : undefined
      const materials = op.materials === null ? undefined : (op.materials ?? s.materials)
      if (
        s.skill !== op.skill ||
        s.prompt !== op.prompt ||
        !!s.write !== write ||
        s.kind !== kind ||
        s.mode !== mode ||
        s.materials !== materials ||
        (phase !== s.phase && w.materials.some(m => m.phase === s.phase || m.phase === phase))
      )
        reset(w, s.id, '执行指令已修改')
      if (phase !== s.phase) s.position = undefined
      if (write && !s.write) w.writeAllowed = false
      Object.assign(s, {
        title: op.title,
        prompt: op.prompt,
        skill: op.skill,
        write,
        mode,
        kind,
        phase,
        materials,
      })
      break
    }
    case 'add': {
      if (w.steps.length >= 180) throw Error('画布已达 180 个节点')
      if (!stagesOf(w)[op.phase]) throw Error('阶段不存在')
      const anchor = op.after ? node(w, op.after) : undefined
      const kind = op.kind ?? 'custom'
      const id = uniqueKinds.includes(kind) ? kind : uid()
      if (w.steps.some(n => n.id === id)) throw Error('此类节点在同一工作流中只能添加一次')
      const s = step(id, op.title, kind, op.phase, anchor ? [anchor.id] : [], op.skill)
      if (uniqueKinds.includes(kind)) s.instanceId = uid()
      if (kind === 'plan') s.roles = op.roles
      s.prompt = op.prompt
      Object.assign(s, assignment(op.bot, op.agent, op.model))

      s.mode = kind === 'custom' ? op.mode : undefined
      s.materials = op.materials
      s.write = ['custom', 'verify'].includes(kind) && !!op.write
      if (isWrite(s)) w.writeAllowed = false
      w.auto = false
      w.steps.push(s)
      break
    }
    case 'remove': {
      const s = node(w, op.id)
      if (s.ticket) throw Error('动态任务请在拆分计划中移除')
      const removed = w.steps.filter(n => n === s || (s.kind === 'plan' && !!n.ticket))
      const ids = new Set(removed.map(n => n.id))
      resetSteps(w, [...new Set(removed.flatMap(n => branch(w, n.id)))], '已移除上游节点')
      w.archived.push(...removed.filter(n => n.messages.length || n.revisions.length))
      w.steps = w.steps.filter(n => !ids.has(n.id))
      if (s.kind === 'plan') {
        w.taskPhase = undefined
        w.tickets = []
        w.reworkLimit = 0
        w.requireToolTrace = false
        w.isolated = false
      }
      for (const d of w.steps) {
        d.deps = [
          ...new Set(
            d.deps.flatMap(k => (!ids.has(k) ? [k] : op.reconnect ? s.deps.filter(id => !ids.has(id)) : [])),
          ),
        ]
        if (d.inputs) for (const id of ids) delete d.inputs[id]
        d.required = d.required?.filter(id => !ids.has(id))
        d.links = undefined
      }
      if (s.kind === 'sign' || s.kind === 'spec' || s.kind === 'plan') w.writeAllowed = false
      break
    }
    case 'route': {
      const to = node(w, op.to)
      if (!to.deps.includes(op.from)) throw Error('依赖不存在')
      const source = node(w, op.from)
      if ((to.inputs?.[op.from] ?? (isDialog(source) ? 'history' : 'result')) === op.pass) break
      reset(w, to.id, '交接内容已修改')
      to.inputs = { ...to.inputs, [op.from]: op.pass }
      break
    }
    case 'connect': {
      const from = node(w, op.from),
        to = node(w, op.to)
      if (op.remove) {
        if (to.required?.includes(from.id)) throw Error('这条依赖属于动态任务，请在拆分计划中调整')
        if (!to.deps.includes(from.id)) throw Error('依赖不存在')
        reset(w, to.id, '依赖已移除')
        to.deps = to.deps.filter(k => k !== from.id)
        if (to.inputs) delete to.inputs[from.id]
        w.writeAllowed = false
      } else {
        if (branch(w, to.id).includes(from)) throw Error('这条连线会造成循环依赖')
        if (to.deps.includes(from.id)) throw Error('依赖已存在')
        reset(w, to.id, '新增前置节点')
        to.deps.push(from.id)
      }
      to.links = undefined
      break
    }
    case 'plan':
      return installPlan(w, op.tickets, op.isolated, op.reworkLimit, op.requireToolTrace, op.roles)
    case 'write':
      w.writeAllowed = op.allow
      if (!op.allow) w.auto = false
      break
    case 'feedback': {
      const s = node(w, op.id),
        target = node(w, op.target)
      if (!op.text.trim()) throw Error('请填写需要修改的地方')
      if (target.merge) throw Error('合入无法撤回，请退回该任务的实现或测试节点')
      if (s === target || !branch(w, target.id).includes(s)) throw Error('只能退回上游节点')
      if (target.status !== 'done') throw Error('目标节点尚未完成')
      reset(w, target.id, '来自' + s.title + '的反馈', true)
      target.feedback = op.text
      notice(s, '退回至' + target.title + ' · ' + op.text)
      notice(target, '收到修改意见 · ' + op.text)
      break
    }
    case 'refreshSpace': {
      const s = node(w, op.id)
      const start = w.steps.find(n => n.space === s.space && n.kind === 'test')
      if (!s.merge || !s.space || !start || s.status === 'done' || blockers(w, s).length)
        throw Error('只有待合入的任务可以重建副本')
      reset(w, start.id, '以当前主工程重新准备隔离副本')
      w.writeAllowed = false
      notice(start, '之前的副本保留在本机。下一次执行将读取最新的主工程。')
      break
    }
    case 'reopen': {
      const s = node(w, op.id)
      if (s.merge) throw Error('合入无法撤回，请重新打开该任务的实现或测试节点')
      if (s.status === 'idle' && !s.stale) throw Error('节点尚未开始')
      reset(w, s.id, op.text || '重新确认', true)
      break
    }
    case 'save': {
      const s = node(w, op.id)
      requireReady(w, s)
      if (s.merge) throw Error('请在核对差异后合入')
      if (
        !['spec', 'meeting', 'manual', 'read', 'plan', 'custom'].includes(s.kind) ||
        isWrite(s) ||
        needsVerdict(s)
      )
        throw Error('此类节点不能手动修改结果')
      if (!op.text.trim()) throw Error('内容不能为空')
      if (output(s) !== op.text.trim()) record(s, op.text.trim(), 'human')
      s.status = 'waiting'
      break
    }
    case 'approve': {
      const s = node(w, op.id)
      requireReady(w, s)
      if (s.merge) throw Error('请先预览差异，再确认合入')
      if (s.kind === 'meeting' || s.kind === 'manual') {
        if (!op.text?.trim() && !output(s))
          throw Error(s.kind === 'manual' ? '请填写人工确认内容' : '请先记录产品会议要点')
        if (op.text?.trim() && op.text.trim() !== output(s)) record(s, op.text.trim(), 'human')
      } else if (s.kind === 'accept') {
        const spec = linkedSpec(w, s)
        const checks = checklist(w)
        if (!checks.length || checks.some(c => !w.checks.includes(c.key))) throw Error('请逐条验证验收条件')
        record(
          s,
          '## 已验收' +
            (spec ? ' · Spec v' + spec.revisions.length : '') +
            '\n\n' +
            checks.map(c => '- [x] ' + c.text).join('\n') +
            '\n\n' +
            (op.text || ''),
          'human',
        )
      } else if (s.kind === 'sign') {
        const source = linkedSpec(w, s)
        const spec = source && latest(source)
        if (source && !spec) throw Error('还没有 Spec')
        w.signed = spec?.id
        record(
          s,
          (source ? '已确认 Spec v' + source.revisions.length : '已确认上游产出') +
            (op.text ? '\n' + op.text : ''),
          'human',
        )
      } else {
        if (s.kind === 'plan') throw Error('请确认任务清单')
        if (s.feedback) throw Error('请先根据退回意见修改产出或重新执行')
        if (needsVerdict(s)) throw Error('需要 Agent 确认测试或审查通过，请修复后重跑')
        const answers = s.messages.slice(s.startIndex).filter(m => m.role === 'ai').length
        if (s.kind === 'ask' && answers < 2) throw Error('请先回答 AI 提出的问题，再确认')
        if (s.kind === 'challenge' && answers < 1) throw Error('请用业务场景反问 AI')
        if (!output(s) || s.status !== 'waiting') throw Error('需先获得有效结果')
      }
      s.status = 'done'
      s.updated = now()
      notice(s, '已确认 · ' + s.title)
      break
    }
    default:
      throw Error('当前操作不支持')
  }
}

export function checklist(w: Workflow) {
  const accept = w.steps.find(n => n.kind === 'accept')
  if (!accept) return []
  const sources = upstream(w, accept)
  const src = sources.find(n => n.kind === 'spec')
  const tickets = sources.some(n => n.kind === 'plan') ? w.tickets : []
  const matches = specItems(src)
  if (!matches.length && !tickets.length)
    return accept.deps.length
      ? accept.deps.map(id => ({
          key: 'node-' + id,
          text: '确认「' + node(w, id).title + '」的产出符合要求',
          group: '前置产出',
        }))
      : [{ key: 'goal', text: w.goal || '确认交付符合要求', group: '目标' }]
  return [
    ...matches.map((text, i) => ({ key: 'spec-' + i, text, group: 'Spec' })),
    ...tickets.flatMap(t =>
      t.criteria.map((text, i) => ({ key: t.id + ':' + i, text, group: t.id + ' ' + t.title })),
    ),
  ]
}
