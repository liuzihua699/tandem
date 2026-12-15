import { ticketsSchema } from './types.ts'
import type { Ticket, Role } from './types.ts'

export function validatePlan(input: unknown): Ticket[] {
  const result = ticketsSchema.safeParse(input)
  if (!result.success) {
    const issue = result.error.issues[0]
    const field: Record<string, string> = {
      id: '编号',
      brief: '说明',
      criteria: '验收条件',
      after: '前置任务',
      title: '标题',
    }
    throw Error(
      issue.path.length
        ? '任务 ' +
            (Number(issue.path[0]) + 1) +
            ' 的' +
            (field[String(issue.path[1])] || '内容') +
            '不完整或过长'
        : '请提供 1 至 32 个任务',
    )
  }
  const list = result.data
  const ids = new Set(list.map(t => t.id.toLowerCase()))
  if (ids.size !== list.length) throw Error('任务编号重复')
  const pending = new Set<string>(),
    done = new Set<string>()
  function visit(id: string) {
    if (done.has(id)) return
    const t = list.find(t => t.id === id)
    if (!t) throw Error('前置任务不存在：' + id)
    if (pending.has(id)) throw Error('有循环依赖，请检查 ' + id)
    pending.add(id)
    t.after = [...new Set(t.after)]
    t.after.forEach(visit)
    pending.delete(id)
    done.add(id)
  }
  list.forEach(t => visit(t.id))
  return list
}
export function parsePlan(source: string): Ticket[] {
  const match = source.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const content = (match?.[1] || source).trim()
  const start = content.indexOf('{'),
    end = content.lastIndexOf('}')
  let obj
  try {
    obj = JSON.parse(content.startsWith('[') ? content : content.slice(start, end + 1))
  } catch {
    throw Error('未能读取任务列表，可请 Agent 重新生成 JSON，或手动添加任务')
  }
  return validatePlan(Array.isArray(obj) ? obj : obj?.tickets)
}
// Normalize a fresh model proposal only. Never rewrite a previously approved plan
// or promote a read-only investigation to an authorized write.
export function proposal(raw: string): Ticket[] {
  return parsePlan(raw).map(t => ({
    ...t,
    strategy: development(t) ? 'delivery' : t.strategy,
    agent: undefined,
    model: undefined,
    sandbox: undefined,
    sourceId: undefined,
    profileId: undefined,
    bot: undefined,
  }))
}
export function taskIssue(list: Ticket[]) {
  const support = list.filter(t => !development(t))
  if (support.length)
    return (
      support.map(t => t.id).join('、') +
      ' 仍是独立调研或验证。请把结论、检查点并入对应交付项，或让规划 Bot 重新拆分。'
    )
  const vague = list.find(t => {
    const title = t.title.trim().replace(/\s+/g, '')
    // Reject common process labels, but allow product features such as
    // “测试报告导出接口” and “创建调研问卷”.
    return (
      /^(?:(?:需求|技术|代码|方案|前期)?调研(?:与|和|及)?(?:分析)?|需求分析|复核调研结论|(?:编写|补充|新增|生成|设计|执行)?(?:失败|单元|回归|集成|接口|自动化)?测试(?:用例|脚本)?|实现与自测|开发实现|独立(?:审查|验证)|代码(?:审查|评审)|联调(?:验证|测试)?|CR)(?:$|[·:：—-])/i.test(
        title,
      ) ||
      /^(?:编写|补充|新增|生成|设计|执行|为).*(?:单元测试|回归测试|测试用例|测试脚本|集成测试)$/.test(
        title,
      ) ||
      /(?:代码审查|代码评审|调研与分析|复核调研结论)$/.test(title)
    )
  })
  return vague ? vague.id + ' 请写清具体交付结果，将调研、测试和自测写入任务要求。' : ''
}
export function formatPlan(tickets: Ticket[]) {
  return tickets
    .map(t =>
      [
        '### ' + t.id + ' · ' + t.title,
        t.brief,
        '执行方式　' + strategyName(t),
        ...(t.covers?.length ? ['Spec 验收条件　' + t.covers.map(n => '#' + n).join('、')] : []),
        ...(t.files?.length ? ['预计改动　' + t.files.join('、')] : []),
        '前置任务　' + (t.after.join('、') || '无'),
        t.criteria.map(c => '- [ ] ' + c).join('\n'),
      ].join('\n\n'),
    )
    .join('\n\n')
}

export const strategyName = (t: Ticket) =>
  ({
    delivery: '实施与自测',
    reviewed: '实施与独立审查',
    implementation: '分步测试、实施与审查',
    research: '调研与复核',
    validation: '独立验证',
  })[t.strategy ?? 'delivery']
export const development = (t: Ticket) => t.strategy !== 'research' && t.strategy !== 'validation'
export function pipeline(t: Ticket, isolated = false): (Role | 'merge')[] {
  if (t.strategy === 'research') return ['research', 'review']
  if (t.strategy === 'validation') return ['verify']
  const steps: (Role | 'merge')[] = t.strategy === 'implementation' ? ['test', 'build'] : ['build']
  // Isolated changes must always pass digest-bound independent review and manual merge.
  if (isolated || t.strategy === 'reviewed' || t.strategy === 'implementation') steps.push('review')
  if (isolated) steps.push('merge')
  return steps
}
export const stepCount = (list: Ticket[], isolated = false) =>
  list.reduce((a, t) => a + pipeline(t, isolated).length, 0)
export function waves(tickets: Ticket[]) {
  const remaining = new Set(tickets)
  const done = new Set<string>()
  const layers: Ticket[][] = []
  while (remaining.size) {
    const batch = Array.from(remaining).filter(t => t.after.every(id => done.has(id)))
    if (!batch.length) throw Error('任务含循环或缺失的依赖')
    layers.push(batch)
    for (const t of batch) {
      remaining.delete(t)
      done.add(t.id)
    }
  }
  return layers
}
export function collisions(list: Ticket[]) {
  const path = (s: string) => s.replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase()
  const overlap: string[] = []
  for (const [i, a] of list.entries()) {
    const froms = (ticket: Ticket) => {
      const parents = new Set(ticket.after)
      for (const id of parents) for (const dep of list.find(t => t.id === id)?.after ?? []) parents.add(dep)
      return parents
    }
    if (!development(a)) continue
    for (const b of list.slice(i + 1)) {
      if (!development(b) || froms(a).has(b.id) || froms(b).has(a.id)) continue
      for (const file of a.files ?? [])
        if (b.files?.some(f => path(f) === path(file))) overlap.push(a.id + ' 与 ' + b.id + ' · ' + file)
    }
  }
  return overlap
}
export function validateCoverage(tickets: Ticket[], count: number) {
  if (!count) return
  const covered = new Set(tickets.flatMap(t => t.covers || []))
  if ([...covered].some(i => i < 1 || i > count)) throw Error('关联的 Spec 条款编号无效')
  const missing = Array.from({ length: count }, (_, i) => i + 1).filter(n => !covered.has(n))
  if (missing.length) throw Error('尚未分配 Spec 条款 ' + missing.map(n => '#' + n).join('、'))
}
