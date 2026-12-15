import type { RunInfo, Agent } from './types.ts'

export type Meter = {
  total?: number
  input?: number
  output?: number
  read?: number
  written?: number
  usd?: number
}
export type UsageRow = Pick<
  RunInfo,
  | 'id'
  | 'flow'
  | 'title'
  | 'node'
  | 'model'
  | 'sourceName'
  | 'sourceId'
  | 'sandbox'
  | 'start'
  | 'end'
  | 'status'
> &
  Meter & {
    name: string
    chat: boolean
    agent: Agent
  }
export type Range = 'today' | 'week' | 'month' | 'all'
export type Metric = 'total' | 'duration' | 'count' | 'hit'
export function periodStart(period: Range, now: number) {
  if (period === 'all') return 0
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - { today: 0, week: 6, month: 29 }[period])
  return +d
}

export function summarizeUsage(rows: UsageRow[], now: number) {
  let total = 0,
    input = 0,
    output = 0,
    read = 0,
    base = 0,
    reports = 0,
    cacheReports = 0,
    duration = 0,
    timed = 0,
    quoted = 0,
    usd = 0,
    ok = 0,
    finished = 0
  const intervals: [number, number][] = []
  for (const r of rows) {
    if (r.status === 'success') ok++
    if (r.status !== 'running') finished++
    if (r.total !== undefined) {
      total += r.total
      reports++
    }
    if (r.usd !== undefined) {
      quoted++
      usd += r.usd
    }
    input += r.input ?? 0
    output += r.output ?? 0
    if (r.read !== undefined && r.input !== undefined && r.input > 0) {
      read += r.read
      base += r.input
      cacheReports++
    }
    const end = r.end ?? (r.status === 'running' ? now : undefined)
    if (end !== undefined && end >= r.start) {
      duration += end - r.start
      timed++
      intervals.push([r.start, end])
    }
  }
  let wall = 0,
    last = 0
  for (const [start, end] of intervals.sort((a, b) => a[0] - b[0])) {
    wall += Math.max(0, end - Math.max(last, start))
    last = Math.max(last, end)
  }
  return {
    count: rows.length,
    reports,
    total: reports ? total : undefined,
    usd: quoted ? usd : undefined,
    quoted,
    input,
    output,
    read,
    base,
    cacheReports,
    hit: base ? read / base : undefined,
    duration: timed ? duration : undefined,
    wall: timed ? wall : undefined,
    timed,
    ok,
    finished,
  }
}
export type UsageSummary = ReturnType<typeof summarizeUsage>

// Calendar buckets use the machine's local time. Carry empty intervals so gaps stay visible.
export function usageSeries(rows: UsageRow[], range: Range, now: number) {
  const first = range === 'all' ? rows.reduce((t, r) => Math.min(t, r.start), now) : periodStart(range, now)
  const hourly = range === 'today'
  const monthly = range === 'all' && now - first > 86400000 * 62
  const key = (t: number) => {
    const d = new Date(t)
    d.setMinutes(0, 0, 0)
    if (!hourly) d.setHours(0)
    if (monthly) d.setDate(1)
    return +d
  }
  const parts = new Map<number, UsageRow[]>()
  for (const row of rows) {
    const k = key(row.start)
    if (!parts.has(k)) parts.set(k, [])
    parts.get(k)!.push(row)
  }
  const buckets = []
  const d = new Date(key(first))
  while (+d <= now) {
    const label = hourly
      ? String(d.getHours()).padStart(2, '0') + ':00'
      : monthly
        ? d.getFullYear() + '/' + (d.getMonth() + 1)
        : d.getMonth() + 1 + '/' + d.getDate()
    buckets.push({ at: +d, label, summary: summarizeUsage(parts.get(+d) ?? [], now) })
    if (hourly) d.setHours(d.getHours() + 1)
    else if (monthly) d.setMonth(d.getMonth() + 1)
    else d.setDate(d.getDate() + 1)
  }
  return buckets
}
