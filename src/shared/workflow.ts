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
  Settings,
  DocumentSpec,
} from './types.ts'
import {
  displayText,
  isExecution,
  pendingReason,
  needsChoice,
  readResolution,
  releaseChecks,
  verdict,
  waitingLabel,
} from './resolution.ts'
export { displayText, verdict } from './resolution.ts'
import { phases, defaults } from './types.ts'
import { reportsRelease } from './issue-release.ts'
import { cautious } from './catalog.ts'
import { botOf, assignment, bindNode } from './bots.ts'
import { fourSteps, parseTemplate, collapseTasks, uniqueKinds } from './templates.ts'
import { validatePlan, formatPlan, pipeline, development, validateCoverage } from './tickets.ts'
import { bundleCandidates, visibleSteps, workTitle } from './task-graph.ts'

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
  w.demo ? 'demo' : (s.bot?.agent ?? s.agent ?? w.agent ?? defaults.defaultAgent)
export const workspaceOf = (w: Workflow, s: Step) => s.extraRoot || w.root
export const sandboxOf = (s: Step) => s.bot?.sandbox ?? s.sandbox
export const effectiveModel = (a: Runner, s: Step, model: string) =>
  a === 'demo' ? '' : (s.bot?.model ?? s.model ?? (sandboxOf(s) ? '' : model))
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
export function createFlow(
  input: ProjectInput,
  template: Blueprint = fourSteps(),
  settings: Settings = defaults,
): Workflow {
  const graph = parseTemplate(template)
  const { agent: legacy, repositories, ...data } = input
  const w: Workflow = {
    stages: graph.stages,
    taskPhase: graph.taskPhase,
    origin: graph.name,
    ...data,
    autoResolve: data.autoResolve ?? true,
    autoConsult: !!data.autoConsult && data.autoResolve !== false,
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
  for (const s of w.steps) bindNode(s, settings, s, legacy ?? graph.agent)
  if (repositories?.length) syncRepositories(w, repositories, settings)
  return w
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
// A question may be sent only to a completed, connected Bot. A dependency
// marked order-only carries neither its output nor a consultation capability.
export function consultationPeers(w: Workflow, s: Step) {
  if (w.chat || w.demo || !w.autoResolve || !w.autoConsult || !isExecution(s) || s.kind === 'review')
    return []
  return upstream(w, s, true).filter(
    n =>
      n.status === 'done' &&
      !n.stale &&
      !n.space &&
      !n.merge &&
      (n.kind === 'repository' ||
        (s.deps.includes(n.id) &&
          s.inputs?.[n.id] !== 'order' &&
          ['build', 'test', 'review', 'verify', 'document', 'spec'].includes(n.kind))) &&
      !cautious(executor(w, n)),
  )
}
export function consultationRequest(w: Workflow, s: Step) {
  const reason = pendingReason(s)
  const revision = latest(s)
  if (reason?.kind !== 'upstream' || !reason.source || !revision?.runId || blockers(w, s).length) return
  if (w.exchanges?.some(q => q.followUpOf === revision.runId)) return
  const peer = consultationPeers(w, s).find(n => n.id === reason.source)
  if (peer) return { to: peer.id, question: reason.summary, revision: revision.id, run: revision.runId }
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
  const waiting =
    active.find(needsChoice) ??
    active.find(s => s.status === 'waiting' || (s.status === 'idle' && (s.merge || s.feedback)))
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
  const rows = visibleSteps(w)
  return {
    state,
    attentionLabel: current?.status === 'waiting' && isExecution(current) ? waitingLabel(current) : undefined,
    archivedAt: w.archivedAt,
    chat: !!w.chat,
    issueRoom: w.issueRoom,
    issue: w.issue,
    stage: current ? stagesOf(w)[current.phase] : undefined,
    current: current && workTitle(w, current),
    currentId: current?.id,
    owner: current ? (isManual(current) ? '我' : botOf(current).name) : undefined,
    id: w.id,
    name: w.name,
    root: w.root,
    updated: w.updated,
    demo: w.demo,
    auto: w.auto,
    total: rows.length,
    done: rows.filter(n => n.status === 'done').length,
    running:
      w.steps.filter(n => n.status === 'running').length +
      (w.exchanges?.filter(q => !q.followUpOf && q.status === 'running').length ?? 0),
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
    const entry = w.steps.find(n => n.ticket === m.ticket && isWrite(n))
    if (m.status !== 'done' && (!entry || !impacted.includes(entry) || entry.id === keepId)) continue
    const space = uid()
    for (const step of w.steps)
      if (step.ticket === m.ticket) {
        step.space = space
        step.reviewed = undefined
      }
  }
  if (impacted.some(n => n.kind === 'accept')) w.checks = []
  for (const s of impacted) {
    if (s.kind === 'sign') {
      w.signed = undefined
      w.signedDocuments = undefined
      w.writeAllowed = false
    }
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
export function begin(w: Workflow, id: string, user: string, runId: string, automatic = false) {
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
  s.messages.push({ id: uid(), at: now(), role: automatic ? 'notice' : 'human', text: user, runId })
  w.updated = s.updated = now()
}
function checkSignature(w: Workflow, s: Step) {
  const signer = upstream(w, s).find(n => n.kind === 'sign')
  const spec = signer && linkedSpec(w, signer)
  if (spec && (!w.signed || latest(spec)?.id !== w.signed)) throw Error('需确认当前版本的 Spec')
  if (
    signer &&
    documentNodes(w).some(
      d =>
        !signer.deps.includes(d.id) ||
        !output(d) ||
        d.status !== 'done' ||
        latest(d)?.id !== w.signedDocuments?.[d.id],
    )
  )
    throw Error('需重新确认整组需求文档')
}
export const needsVerdict = (s: Step) => isExecution(s) || (s.kind === 'custom' && s.mode === 'check')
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
  const parsed = isExecution(s) ? readResolution(r.text, !!w.issue && reportsRelease(s)) : undefined
  const content = parsed?.content ?? r.text
  s.messages.push({ id: uid(), at: now(), role: 'ai', text: content, agent, runId })
  if (!isManual(s)) {
    record(s, content, agent, runId)
    if (parsed?.report) latest(s)!.report = parsed.report
  }
  const decision = verdict(content)
  if (
    ['read', 'repository', 'document', 'spec'].includes(s.kind) &&
    (decision === 'BLOCKED' || decision === 'CHANGES' || !displayText(r.text).trim())
  ) {
    s.status = 'error'
    s.stale = true
    s.lastError =
      s.kind === 'repository'
        ? '未完成仓库研读，请检查目录和权限后重试，或手动补充已核实的代码依据。'
        : '当前资料不足或产出不完整，请补充后重试，或手动录入已核实的内容。'
    notice(s, s.lastError)
    w.auto = false
    return
  }
  if (parsed?.error) {
    s.proofIssue = parsed.error
    notice(s, parsed.error)
  } else if (needsVerdict(s) && (decision === 'PASS' || decision === 'CHANGES')) {
    if (!displayText(content).trim()) s.proofIssue = '只有结论，缺少证据或修改意见。请补充依据并重新执行。'
    else if (proofRequired(w, s) && !evidence?.results)
      s.proofIssue = '本次未收到 CLI 的工具结果，流程已暂停。请核对动向并重新执行。'
    if (s.proofIssue) notice(s, s.proofIssue)
  }
  const pass = decision === 'PASS' && !s.proofIssue
  s.status =
    s.kind === 'read' ||
    s.kind === 'repository' ||
    (s.kind === 'custom' && s.mode === 'auto') ||
    (needsVerdict(s) && pass)
      ? 'done'
      : 'waiting'
  if (s.status === 'done') s.feedback = undefined
  if (needsVerdict(s) && !pass) {
    const reason = displayText(content).trim()
    const report = pendingReason(s)
    const limit = w.reworkLimit ?? 0
    if (
      !s.proofIssue &&
      w.auto &&
      w.isolated &&
      s.space &&
      s.kind === 'review' &&
      s.ticket &&
      decision === 'CHANGES' &&
      (!report || report.kind === 'technical') &&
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
    // Only independent, already authorized branches may continue. This node and
    // its descendants remain blocked until a fresh, evidenced pass.
    if (!w.autoResolve || (report?.kind !== 'technical' && report?.kind !== 'upstream')) w.auto = false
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
  settings: Settings,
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
  const tickets = validatePlan(list).map(t => ({ ...t, strategy: t.strategy ?? ('delivery' as const) }))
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
          n = step(
            id,
            t.strategy === 'implementation' ? '实现与自测' : t.title,
            'build',
            taskPhase,
            deps,
            'implement',
          )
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
      bindNode(n, settings, binding ?? {}, w.agent)
      return {
        ...n,
        space,
        instanceId: uid(),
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
    original.required = n.deps.filter(d => leaves.includes(d) || original.required?.includes(d))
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
  notice(
    anchor,
    '已确认 ' +
      tickets.length +
      ' 项任务' +
      (group.length > tickets.length ? '，含 ' + group.length + ' 个内部步骤' : ''),
  )
  w.checks = []
}
export const documentNodes = (w: Workflow) => w.steps.filter(s => !!s.document)
export const canSplitDocuments = (w: Workflow) =>
  w.steps.some(s => s.id === 'sign' && s.deps.includes('spec'))
export function confirmsDocuments(w: Workflow, s: Step) {
  if (s.kind !== 'challenge' || !canSplitDocuments(w)) return false
  const deps = upstream(w, node(w, 'spec'))
  return deps.filter(n => n.kind === 'challenge').at(-1)?.id === s.id
}
function archiveSet(w: Workflow, removed: Step[]) {
  const ids = new Set(removed.map(s => s.id))
  w.archived.push(...removed.filter(n => n.messages.length || n.revisions.length))
  w.steps = w.steps.filter(s => !ids.has(s.id))
  for (const n of w.steps) {
    n.deps = n.deps.filter(d => !ids.has(d))
    if (n.required) n.required = n.required.filter(d => !ids.has(d))
    if (n.inputs) for (const id of ids) delete n.inputs[id]
  }
}
function syncDocuments(w: Workflow, items: DocumentSpec[], settings: Settings) {
  if (!canSplitDocuments(w)) throw Error('文档清单需要「编写 Spec」直接连接签署节点')
  const spec = node(w, 'spec'),
    sign = node(w, 'sign')
  const before = documentNodes(w)
  const names = items.map(d => d.name.trim().toLowerCase())
  if (
    items.length > 15 ||
    names.some(v => !v || v === 'spec' || v === spec.title.trim().toLowerCase()) ||
    new Set(names).size !== names.length
  )
    throw Error('文档名称不能为空或重复，Spec 已包含在清单中')
  if (w.steps.length - before.length + items.length > 180) throw Error('文档展开后超过 180 个节点')
  if (JSON.stringify(before.map(d => d.document)) === JSON.stringify(items)) return
  const removed = before.filter(n => !items.some(d => d.name === n.document!.name))
  if (removed.some(d => d.status === 'running')) throw Error('请先停止文档生成')
  const group = items.map(d => {
    const keep = before.find(n => n.document!.name === d.name)
    if (keep) {
      if (keep.document!.brief !== d.brief) {
        resetSteps(w, [keep], '文档要求已修改')
        keep.document = { ...d }
      }
      return keep
    }
    const n = step('doc-' + uid(), '编写' + d.name, 'document', spec.phase, [spec.id])
    n.document = { ...d }
    n.required = [spec.id]
    n.instanceId = uid()
    bindNode(n, settings, spec)
    return n
  })
  reset(w, sign.id, '文档清单已更新')
  archiveSet(w, removed)
  w.steps = w.steps.filter(n => !n.document)
  w.steps.splice(w.steps.indexOf(spec) + 1, 0, ...group)
  const ids = group.map(n => n.id)
  sign.deps = [...sign.deps.filter(id => !ids.includes(id)), ...ids]
  sign.links = undefined
  sign.position = undefined
  sign.required = [...new Set([...(sign.required || []), ...ids])]
  notice(
    sign,
    '本次需签署 ' + (1 + items.length) + ' 份文档 · ' + ['Spec', ...items.map(d => d.name)].join('、'),
  )
}
export const repoName = (root: string) =>
  root
    .split(/[\\/]+/)
    .filter(Boolean)
    .at(-1) || root
function syncRepositories(w: Workflow, roots: string[], settings: Settings) {
  const old = w.steps.filter(s => s.extraRoot)
  const compare = (r: string) => r.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
  if (new Set([w.root, ...roots].map(compare)).size !== roots.length + 1) throw Error('请移除重复的代码仓库')
  if (roots.length > 15 || roots.some(r => !r)) throw Error('最多支持 15 个附加仓库，请选择有效目录')
  if (JSON.stringify(roots) === JSON.stringify(old.map(n => n.extraRoot))) return
  let anchor = w.steps.find(n => n.id === 'repository')
  if (w.steps.length - old.length + roots.length + (anchor ? 0 : 1) > 180)
    throw Error('添加仓库后超过 180 个节点')
  if (!anchor) {
    const next = ['ask', 'challenge', 'spec'].map(k => w.steps.find(s => s.kind === k)).find(Boolean)
    anchor = step('repository', '代码仓库', 'repository', next?.phase ?? 0, [], 'codebase-design')
    bindNode(anchor, settings)
    w.steps.splice(next ? w.steps.indexOf(next) : 0, 0, anchor)
    if (next) next.deps.push(anchor.id)
  }
  const targets = w.steps.filter(n => n.deps.includes(anchor!.id))
  const changed = [...new Set(targets.flatMap(n => branch(w, n.id)))]
  resetSteps(w, changed, '关联代码仓库已改变')
  const group = roots.map((root, index) => {
    const keep = old.find(s => s.extraRoot === root)
    const title = ('代码仓库 ' + (index + 2) + ' · ' + repoName(root)).slice(0, 90)
    if (keep) {
      if (/^代码仓库 \d+ · /.test(keep.title)) keep.title = title
      return keep
    }
    const r = step('repo-' + uid(), title, 'repository', anchor.phase, [...anchor.deps], anchor.skill)
    r.extraRoot = root
    r.inputs = anchor.inputs && { ...anchor.inputs }
    r.prompt = anchor.prompt
    r.materials = anchor.materials
    r.instanceId = uid()
    bindNode(r, settings, anchor)
    return r
  })
  archiveSet(
    w,
    old.filter(n => !group.includes(n)),
  )
  w.steps = w.steps.filter(n => !n.extraRoot)
  w.steps.splice(w.steps.indexOf(anchor) + 1, 0, ...group)
  for (const target of targets) {
    for (const n of group)
      if (!target.deps.includes(n.id)) {
        target.deps.push(n.id)
        const pass = target.inputs?.[anchor.id]
        if (pass) target.inputs = { ...target.inputs, [n.id]: pass }
      }
    target.links = undefined
  }
  w.repositories = [...roots]
}
export function change(w: Workflow, op: Action, settings: Settings = defaults) {
  if (
    [
      'stages',
      'add',
      'remove',
      'configure',
      'connect',
      'route',
      'plan',
      'bundleTests',
      'documents',
      'project',
    ].includes(op.type) &&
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
    case 'releaseCheck': {
      const item = releaseChecks(w).find(c => c.key === op.key)
      if (!item) throw Error('节点版本已改变，请刷新上线前核验清单')
      const { revision, index } = item
      if (op.note === null) {
        if (revision.verified) delete revision.verified[index]
      } else {
        const note = op.note.trim()
        if (!note || note.length > 400 || /[\r\n\0]/.test(note)) throw Error('请简要记录核验结果')
        ;(revision.verified ??= {})[index] = { note, at: now() }
      }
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
      if (op.repositories) syncRepositories(w, op.repositories, settings)
      if (op.autoResolve !== undefined) w.autoResolve = op.autoResolve
      if (op.autoConsult !== undefined) w.autoConsult = op.autoConsult
      if (!w.autoResolve) w.autoConsult = false
      Object.assign(w, { name: op.name, goal: op.goal })
      break
    case 'documents':
      syncDocuments(w, op.documents, settings)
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
        w.materials.push({
          id: uid(),
          at: now(),
          name: item.name,
          content: item.content,
          phase: op.phase,
          url: item.url,
          sourceType: item.sourceType,
        })
      break
    }
    case 'attachDocument': {
      const item = w.materials.find(m => m.id === op.id)
      if (!item || item.from || item.sourceType !== 'link' || item.url !== op.url)
        throw Error('资料已变化，请关闭预览后重新读取')
      if (!op.content.trim() || op.content.length > 150000) throw Error('请检查正文，最多 15 万字符')
      if (w.materials.reduce((n, m) => n + (m === item ? op.content.length : m.content.length), 0) > 420000)
        throw Error('本流程资料超过 42 万字符，未保存正文')
      resetSteps(w, inputDependents(w, false, item.phase), '链接资料已补充正文')
      Object.assign(item, { content: op.content, sourceType: 'web', at: now() })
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
          if (w.chat)
            Object.assign(item, assignment(op.bot, op.agent, op.model, op.sandbox, op.sourceId, op.profileId))
          else bindNode(item, settings, op)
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
      if (s.document && (op.title !== s.title || op.phase !== s.phase))
        throw Error('在文档清单中调整名称和归属')
      if (s.extraRoot && op.phase !== s.phase) throw Error('附加仓库跟随主仓库的阶段')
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
      if (!s.bot) bindNode(s, settings)
      if (s.id === 'repository') for (const r of w.steps.filter(n => n.extraRoot)) r.phase = s.phase
      if (s.id === 'spec') for (const d of documentNodes(w)) d.phase = s.phase
      break
    }
    case 'add': {
      if (w.steps.length >= 180) throw Error('画布已达 180 个节点')
      if (!stagesOf(w)[op.phase]) throw Error('阶段不存在')
      const anchor = op.after ? node(w, op.after) : undefined
      if (anchor?.document || anchor?.extraRoot) throw Error('请将后续节点连接到确认文档或汇总节点')
      const kind = op.kind ?? 'custom'
      if (kind === 'document') throw Error('请通过文档清单添加文档')
      const id = uniqueKinds.includes(kind) ? kind : uid()
      if (w.steps.some(n => n.id === id)) throw Error('此类节点在同一工作流中只能添加一次')
      const s = step(id, op.title, kind, op.phase, anchor ? [anchor.id] : [], op.skill)
      if (uniqueKinds.includes(kind)) s.instanceId = uid()
      if (kind === 'plan') s.roles = op.roles
      s.prompt = op.prompt
      bindNode(s, settings, op)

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
      if (s.extraRoot || (s.kind === 'repository' && w.steps.some(n => n.extraRoot)))
        throw Error('请在流程设置中调整代码仓库')
      if (s.document || (['spec', 'sign'].includes(s.kind) && documentNodes(w).length))
        throw Error('请先在文档清单中移除附加文档')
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
      if (from.extraRoot || to.extraRoot || from.document || to.document)
        throw Error('此依赖由仓库或文档清单管理')
      if ((from.kind === 'repository' || to.kind === 'repository') && w.steps.some(n => n.extraRoot))
        throw Error('调整仓库依赖前，请先移除附加仓库')
      if (op.remove && documentNodes(w).length && from.kind === 'spec' && to.kind === 'sign')
        throw Error('请先在文档清单中移除附加文档')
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
    case 'bundleTests': {
      const plan = node(w, 'plan')
      const candidates = bundleCandidates(w)
      if (
        !candidates.length ||
        latest(plan)?.id !== op.plan ||
        candidates.length !== op.ids.length ||
        candidates.some((item, i) => item.ticket.id !== op.ids[i])
      )
        throw Error('计划或执行状态已有变化，请重新查看可合并的任务')
      checkSignature(w, plan)
      const removed = new Set<Step>()
      for (const {
        ticket,
        members: [test, build],
      } of candidates) {
        build.deps = [...test.deps]
        build.required = [...test.deps]
        build.links = undefined
        build.title = ticket.title
        ticket.strategy = 'reviewed'
        removed.add(test)
      }
      w.steps = w.steps.filter(s => !removed.has(s))
      w.writeAllowed = false
      record(
        plan,
        formatPlan(
          w.tickets.map(t =>
            !t.strategy && w.steps.some(n => n.ticket === t.id && n.kind === 'test')
              ? { ...t, strategy: 'implementation' }
              : t,
          ),
        ),
        'human',
      )
      notice(plan, '已将 ' + op.ids.join('、') + ' 的测试并入实施。保留独立审查和原有合入要求。')
      break
    }
    case 'plan':
      return installPlan(w, settings, op.tickets, op.isolated, op.reworkLimit, op.requireToolTrace, op.roles)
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
      const start = w.steps.find(n => n.space === s.space && isWrite(n))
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
        !['spec', 'document', 'repository', 'meeting', 'manual', 'read', 'plan', 'custom'].includes(s.kind) ||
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
        const docs = documentNodes(w)
        if (docs.some(d => !s.deps.includes(d.id) || d.status !== 'done' || !output(d)))
          throw Error('请先确认所有需求文档')
        w.signedDocuments = Object.fromEntries(docs.map(d => [d.id, latest(d)!.id]))
        w.signed = spec?.id
        record(
          s,
          (source ? '已确认 Spec v' + source.revisions.length : '已确认上游产出') +
            docs.map(d => '\n- ' + d.document!.name + ' v' + d.revisions.length).join('') +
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
        if (op.documents && s.kind === 'challenge') syncDocuments(w, op.documents, settings)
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
