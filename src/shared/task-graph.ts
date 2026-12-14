import type { Step, Ticket, Workflow } from './types.ts'
import { botOf, builtins } from './bots.ts'
import { development } from './tickets.ts'

export type WorkItem = {
  ticket: Ticket
  members: Step[]
  current: Step
  after: string[]
}

// The execution graph stays canonical. A workflow can contain user-created
// links in addition to the planner's "after" edges, including links to legacy steps.
export function taskGraph(w: Workflow) {
  const steps = new Map(w.steps.map(s => [s.id, s]))
  const groups = new Map<string, Step[]>()
  for (const s of w.steps)
    if (s.ticket) {
      if (!groups.has(s.ticket)) groups.set(s.ticket, [])
      groups.get(s.ticket)!.push(s)
    }
  const all: WorkItem[] = []
  for (const ticket of w.tickets) {
    const members = groups.get(ticket.id)
    if (!members?.length) continue
    const current =
      members.find(s => s.status === 'running') ??
      members.find(s => s.status !== 'done') ??
      members[members.length - 1]
    const parents = new Set<string>()
    for (const s of members)
      for (const dep of s.deps) {
        const other = steps.get(dep)?.ticket
        if (other && other !== ticket.id) parents.add(other)
      }
    all.push({ ticket, members, current, after: [...parents] })
  }
  const work = all.filter(item => development(item.ticket))
  // A read-only custom workflow still has to be usable on its own.
  const support = work.length ? all.filter(item => !development(item.ticket)) : []
  return { all, tasks: work.length ? work : all, support }
}

export function visibleSteps(w: Workflow): Step[] {
  if (!w.tickets.length) return w.steps
  const rep = new Map(taskGraph(w).all.map(t => [t.ticket.id, t.current]))
  return w.steps.filter(s => !s.ticket || !rep.has(s.ticket) || rep.get(s.ticket) === s)
}

export function workTitle(w: Workflow, s: Step) {
  return (s.ticket && w.tickets.find(t => t.id === s.ticket)?.title) || s.title
}

export function partTitle(s: Step, ticket?: Ticket) {
  if (s.merge) return '核对并合入'
  if (s.kind === 'build' && (!ticket || s.title === ticket.title || s.title === '实现与自测'))
    return '实施与自测'
  return s.title
}

export function workLabel(w: Workflow, s: Step) {
  if (!s.ticket) return s.title
  const title = workTitle(w, s)
  return (
    s.ticket +
    ' · ' +
    title +
    (s.title === title
      ? ''
      : ' · ' +
        partTitle(
          s,
          w.tickets.find(t => t.id === s.ticket),
        ))
  )
}

// Derive screen edges from the actual graph. Hidden support steps are traversed
// for drawing only. The scheduler and all permission checks use the original deps.
export function projectGraph(w: Workflow, hideSupport = false) {
  const { all, support } = taskGraph(w)
  const hidden = new Set(hideSupport ? support : [])
  const itemOf = new Map(all.flatMap(item => item.members.map(s => [s.id, item] as const)))
  const index = new Map(w.steps.map(s => [s.id, s]))
  const groupId = (s: Step) => itemOf.get(s.id)?.members[0].id ?? s.id
  const rows = []
  for (const s of w.steps) {
    const item = itemOf.get(s.id)
    if (item && (hidden.has(item) || item.members[0] !== s)) continue
    const deps = new Set<string>()
    const inputs = new Set((item?.members ?? [s]).flatMap(m => m.deps))
    for (const id of inputs) {
      const step = index.get(id)
      if (!step) continue
      const prior = itemOf.get(id)
      if (prior && hidden.has(prior)) {
        for (const dep of step.deps) inputs.add(dep)
      } else if (groupId(step) !== s.id) deps.add(groupId(step))
    }
    rows.push({ id: s.id, current: item?.current ?? s, item, deps: [...deps] })
  }
  return rows
}

// Only an untouched, standard test -> build pair is eligible. No new write
// target is created and no independent review / merge is ever removed.
export function bundleCandidates(w: Workflow) {
  const plan = w.steps.find(n => n.kind === 'plan')
  if (
    w.demo ||
    w.auto ||
    plan?.status !== 'done' ||
    plan.stale ||
    plan.roles?.test ||
    w.steps.some(n => n.status === 'running') ||
    w.exchanges?.some(q => q.status === 'running')
  )
    return []
  return taskGraph(w).tasks.filter(({ ticket, members }) => {
    if (ticket.strategy && ticket.strategy !== 'implementation') return false
    const [test, build, review] = members
    if (test?.kind !== 'test' || build?.kind !== 'build' || review?.kind !== 'review') return false
    if (
      members.some(
        s =>
          s.status !== 'idle' ||
          s.runId ||
          s.stale ||
          s.feedback ||
          s.revisions.length ||
          s.messages.length ||
          s.phase !== test.phase,
      )
    )
      return false
    const bot = botOf(test)
    const usual = builtins.test
    if (
      bot.id !== usual.id ||
      bot.name !== usual.name ||
      bot.instructions !== usual.instructions ||
      bot.role !== usual.role ||
      bot.skill ||
      bot.profileId ||
      bot.profile ||
      bot.sandbox ||
      test.sandbox
    )
      return false
    if (
      test.agent !== build.agent ||
      bot.agent !== botOf(build).agent ||
      bot.model !== botOf(build).model ||
      build.title !== '实现与自测' ||
      build.skill !== 'implement' ||
      build.materials !== undefined ||
      build.sandbox ||
      botOf(build).sandbox ||
      test.model !== build.model ||
      test.space !== build.space ||
      test.title !== '编写失败测试' ||
      test.skill !== 'tdd' ||
      test.prompt ||
      build.prompt ||
      test.materials !== undefined
    )
      return false
    if (
      (test.inputs && Object.keys(test.inputs).length) ||
      (build.inputs && Object.keys(build.inputs).length)
    )
      return false
    if (
      build.deps.length !== 1 ||
      build.deps[0] !== test.id ||
      !test.required?.length ||
      test.required.length !== test.deps.length ||
      !test.deps.every(id => test.required?.includes(id))
    )
      return false
    if (
      w.exchanges?.some(q => q.from === test.id || q.to === test.id) ||
      w.sent?.some(d => d.step === test.id)
    )
      return false
    return !w.steps.some(
      n => n !== build && (n.deps.includes(test.id) || n.required?.includes(test.id) || n.inputs?.[test.id]),
    )
  })
}
