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
  t.strategy === 'research' ? '调研与复核' : t.strategy === 'validation' ? '独立验证' : '测试驱动实施'
export const development = (t: Ticket) => !t.strategy || t.strategy === 'implementation'
export const pipeline = (t: Ticket, isolated = false): (Role | 'merge')[] =>
  t.strategy === 'research'
    ? ['research', 'review']
    : t.strategy === 'validation'
      ? ['verify']
      : ['test', 'build', 'review', ...(isolated ? ['merge' as const] : [])]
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
