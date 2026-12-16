import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Activity,
  ArrowDownToLine,
  BarChart3,
  ChevronDown,
  ChevronUp,
  Clock3,
  DatabaseZap,
  Gauge,
  RefreshCcw,
} from 'lucide-react'
import { names } from '../shared/types'
import { periodStart, summarizeUsage, usageSeries } from '../shared/usage'
import type { Metric, Range, UsageRow, UsageSummary } from '../shared/usage'
import { api, cn, Select, when } from './ui'

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const num = (n?: number) => (n === undefined ? '—' : n.toLocaleString('zh-CN'))
const count = (n?: number) => (n === undefined ? '—' : n < 10000 ? num(n) : compact.format(n))
const estimated = (value?: number) =>
  value === undefined
    ? '—'
    : value > 0 && value < 0.01
      ? '<$0.01'
      : '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const percent = (v?: number) => (v === undefined ? '—' : (v * 100).toFixed(1) + '%')
function elapsed(ms?: number) {
  if (ms === undefined) return '—'
  if (ms > 0 && ms < 1000) return '<1 秒'
  const t = Math.floor(ms / 1000)
  return t < 60
    ? t + ' 秒'
    : t < 3600
      ? Math.floor(t / 60) + ' 分 ' + (t % 60) + ' 秒'
      : Math.floor(t / 3600) + ' 时 ' + (Math.floor(t / 60) % 60) + ' 分'
}
const periods = { today: '今天', week: '近 7 天', month: '近 30 天', all: '全部时间' }
const metrics = {
  total: { label: 'Token 消耗', format: count, icon: DatabaseZap },
  duration: { label: '总耗时', format: elapsed, icon: Clock3 },
  hit: { label: '缓存命中率', format: percent, icon: Gauge },
  count: { label: '运行次数', format: count, icon: Activity },
}
const metricKeys = Object.keys(metrics) as Metric[]
const modelName = (r: UsageRow) => r.model || 'CLI 默认模型'
const states = { running: '运行中', success: '成功', error: '失败', cancelled: '中断' }
const scopeLabels = { all: '所有来源', project: '仅需求', chat: '仅对话' }
type Scope = keyof typeof scopeLabels
const unique = (values: string[]) => Array.from(new Set(values)).sort()
const tips = (s: UsageSummary) => ({
  total:
    '上报 Token 的运行 ' +
    s.reports +
    ' / ' +
    s.count +
    ' 次，共 ' +
    num(s.total) +
    ' Token。输入包含缓存读取，推理已计入输出。',
  duration: '累计各次 Agent 运行耗时，含并行任务。去掉重叠时段后为 ' + elapsed(s.wall) + '。',
  hit:
    '缓存读取 ' +
    num(s.read) +
    ' ÷ 已上报缓存的输入 ' +
    num(s.base) +
    '，覆盖 ' +
    s.cacheReports +
    ' 次运行。',
  count:
    '一次运行从启动 Agent 到本次结束，可能包含多次模型请求。已结束 ' +
    s.finished +
    ' 次，成功 ' +
    s.ok +
    ' 次。',
})
function UsageChart({
  rows,
  metric,
  range,
  now,
}: {
  rows: UsageRow[]
  metric: Metric
  range: Range
  now: number
}) {
  const parts = useMemo(() => usageSeries(rows, range, now), [rows, range, now])
  const [hover, set] = useState<number>()
  const scale = metric === 'hit' ? 1 : Math.max(1, ...parts.map(p => p.summary[metric] ?? 0))
  const { format, label } = metrics[metric]
  const hovered = hover === undefined ? undefined : parts[hover]
  const stride = Math.ceil(parts.length / 9)
  const show = (s: UsageSummary) =>
    s.count === 0 && metric !== 'hit' ? format(0) : metric === 'total' ? num(s.total) : format(s[metric])
  const hasData = rows.length > 0 && parts.some(p => p.summary[metric] !== undefined)
  return (
    <div className="usage-trend">
      <div className="usage-caption">
        <b>
          {label} · {range === 'today' ? '按小时' : parts.some(p => p.label.length >= 6) ? '按月' : '按天'}
        </b>
        <span>{hovered ? hovered.label + '　' + show(hovered.summary) : '按运行开始时间统计'}</span>
      </div>
      {hasData ? (
        <div className="usage-plot">
          <div className="usage-axis">
            <span>{format(scale)}</span>
            <span>0</span>
          </div>
          <div className="usage-bars" onMouseLeave={() => set(undefined)} onBlur={() => set(undefined)}>
            {parts.map((p, i) => {
              const v = p.summary[metric]
              const h = ((v ?? 0) / scale) * 100
              const key = p.label + '，' + label + ' ' + show(p.summary) + '，' + p.summary.count + ' 次运行'
              return (
                <button
                  key={p.at}
                  className={cn(i === hover && 'current')}
                  onMouseEnter={() => set(i)}
                  onFocus={() => set(i)}
                  aria-label={key}
                  onKeyDown={e => {
                    if (e.key === 'Escape') set(undefined)
                  }}
                >
                  <i style={{ height: h + '%', minHeight: h ? 2 : 0 }} />
                  {i % stride === 0 && <em>{p.label}</em>}
                  {hover === i && (
                    <span className={cn('usage-tooltip', i >= parts.length / 2 && 'right')} role="tooltip">
                      <b>
                        {p.label} · {p.summary.count} 次运行
                      </b>
                      <span>
                        {label}　{show(p.summary)}
                      </span>
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      ) : (
        <div className="usage-empty">
          {rows.length ? '当前运行未上报' + label + '数据' : '所选范围内暂无运行记录'}
        </div>
      )}
    </div>
  )
}

type Group = 'model' | 'agent' | 'source' | 'log' | 'provider'
const groupBy = (r: UsageRow, g: Group, project: boolean) =>
  g === 'model'
    ? modelName(r)
    : g === 'provider'
      ? r.sourceId || 'cli/' + r.agent + '/' + (r.sandbox || '')
      : g === 'agent'
        ? names[r.agent]
        : g === 'source'
          ? project
            ? r.node
            : r.flow
          : r.id
function Details({
  rows,
  project,
  now,
  metric,
}: {
  rows: UsageRow[]
  project: boolean
  now: number
  metric: Metric
}) {
  const [tab, set] = useState<Group>('model')
  const tabs = {
    model: '模型',
    agent: 'Agent',
    provider: '模型来源',
    source: project ? '节点' : '需求与对话',
    log: '运行明细',
  }
  const [limit, more] = useState(10)
  const groups = useMemo(() => {
    const by = new Map<string, UsageRow[]>()
    for (const r of rows) {
      const k = groupBy(r, tab, project)
      if (!by.has(k)) by.set(k, [])
      by.get(k)!.push(r)
    }
    const list = [...by].map(([key, items]) => ({ key, first: items[0], s: summarizeUsage(items, now) }))
    return tab === 'log' ? list : list.sort((a, b) => (b.s[metric] ?? -1) - (a.s[metric] ?? -1))
  }, [tab, rows, project, now, metric])
  const log = tab === 'log'
  const priced = rows.some(r => r.usd !== undefined)
  return (
    <div className="usage-details">
      <div className="usage-tabs">
        {(Object.keys(tabs) as Group[])
          .filter(t => t !== 'provider' || tab === 'provider' || rows.some(r => r.sourceId || r.sandbox))
          .map(t => (
            <button
              key={t}
              aria-pressed={tab === t}
              onClick={() => {
                set(t)
                more(10)
              }}
            >
              {tabs[t]}
            </button>
          ))}
      </div>
      <div className="usage-scroll">
        <table>
          <thead>
            <tr>
              <th>{log ? '开始时间 · ' + (project ? '节点' : '来源') : tabs[tab]}</th>
              <th>{log ? 'Agent / 模型' : '运行次数'}</th>
              <th>Token</th>
              {priced && <th>CLI 估算</th>}
              <th>总耗时</th>
              <th>缓存命中率</th>
              <th>{log ? '状态' : '成功率'}</th>
            </tr>
          </thead>
          <tbody>
            {groups.slice(0, limit).map(({ key, first: r, s }) => {
              const title =
                tab === 'provider'
                  ? [r.sourceName || '跟随 CLI', names[r.agent], r.sandbox].filter(Boolean).join(' · ')
                  : tab === 'source' || log
                    ? project
                      ? r.title
                      : r.name
                    : key
              return (
                <tr key={key}>
                  <td title={title}>
                    <span>
                      {log ? when(r.start) + ' · ' : ''}
                      {title}
                    </span>
                    {(log || tab === 'source') && (
                      <small>
                        {project ? r.node : (r.chat ? '对话' : '需求') + (log ? ' · ' + r.title : '')}
                      </small>
                    )}
                  </td>
                  <td>
                    {log ? (
                      <span
                        title={[names[r.agent], r.sandbox, r.sourceName, modelName(r)]
                          .filter(Boolean)
                          .join(' / ')}
                      >
                        {names[r.agent]} / {modelName(r)}
                      </span>
                    ) : (
                      num(s.count)
                    )}
                  </td>
                  <td title={tips(s).total}>{num(s.total)}</td>
                  {priced && (
                    <td title={'CLI 上报费用 ' + s.quoted + ' / ' + s.count + ' 次'}>{estimated(s.usd)}</td>
                  )}
                  <td title={tips(s).duration}>{elapsed(s.duration)}</td>
                  <td title={tips(s).hit}>{percent(s.hit)}</td>
                  <td>{log ? states[r.status] : percent(s.finished ? s.ok / s.finished : undefined)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {groups.length > limit && (
        <button className="usage-more" onClick={() => more(n => n + 20)}>
          查看更多 · 还有 {groups.length - limit} 条
        </button>
      )}
    </div>
  )
}

export function Usage({ flow }: { flow?: string }) {
  const [all, set] = useState<UsageRow[]>()
  const [failed, fail] = useState(false)
  const [now, clock] = useState(Date.now)
  const [open, expand] = useState(false)
  const [metric, choose] = useState<Metric>('total')
  const [period, range] = useState<Range>(flow ? 'all' : 'today')
  const [agent, pickAgent] = useState('')
  const [model, pickModel] = useState('')
  const [scope, source] = useState<Scope>('all')
  const load = useCallback(async () => {
    try {
      const data = await api<UsageRow[]>({ cmd: 'usage', flow })
      set(data)
      fail(false)
      clock(Date.now())
    } catch {
      fail(true)
    }
  }, [flow])
  useEffect(() => {
    void load()
    let timer = 0
    const off = window.tandem.listen(n => {
      if (n.kind === 'updates') return
      if (flow && n.flow && n.flow !== flow) return
      if (n.kind === 'trace' && n.event.kind !== 'usage') return
      if (!timer)
        timer = window.setTimeout(() => {
          timer = 0
          void load()
        }, 350)
    })
    return () => {
      off()
      clearTimeout(timer)
    }
  }, [flow, load])
  const running = all?.some(r => r.status === 'running')
  useEffect(() => {
    const timer = window.setInterval(() => clock(Date.now()), running ? 1000 : 30000)
    return () => clearInterval(timer)
  }, [running])
  const start = periodStart(period, now)
  const periodRows = useMemo(() => (all ?? []).filter(r => r.start >= start), [all, start])
  const scoped = useMemo(
    () => periodRows.filter(r => scope === 'all' || r.chat === (scope === 'chat')),
    [periodRows, scope],
  )
  const agents = useMemo(() => unique(scoped.map(r => r.agent)), [scoped])
  const byAgent = useMemo(() => scoped.filter(r => !agent || r.agent === agent), [scoped, agent])
  const models = useMemo(() => unique(byAgent.map(modelName)), [byAgent])
  const rows = useMemo(() => byAgent.filter(r => !model || modelName(r) === model), [byAgent, model])
  const s = useMemo(() => summarizeUsage(rows, now), [rows, now])
  const reset = () => {
    source('all')
    pickAgent('')
    pickModel('')
  }
  const targeted = !!(agent || model || scope !== 'all')
  const help = tips(s)
  const filters = [
    scope !== 'all' ? scopeLabels[scope] : '',
    agent && names[agent as UsageRow['agent']],
    model,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <section className={cn('usage-panel', open && 'usage-open')} aria-label="用量统计">
      <div className="usage-summary">
        <div className="usage-period">
          <strong>
            <BarChart3 size={16} />
            用量统计
          </strong>
          <Select
            aria-label="统计时间"
            value={period}
            onChange={e => {
              range(e.target.value as Range)
              reset()
            }}
          >
            {Object.entries(periods).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </div>
        <div className="usage-metrics">
          {metricKeys.map(id => {
            const { label, format, icon: Icon } = metrics[id]
            const value = s.count === 0 && id !== 'hit' ? 0 : s[id]
            return (
              <button
                key={id}
                title={help[id]}
                aria-pressed={open && metric === id}
                onClick={() => {
                  choose(id)
                  expand(true)
                }}
              >
                <span>
                  <Icon size={14} />
                  {label}
                </span>
                <b data-usage={id}>{!all || failed ? '—' : format(value)}</b>
              </button>
            )
          })}
        </div>
        <button className="usage-toggle" aria-expanded={open} onClick={() => expand(v => !v)}>
          {open ? '收起' : '明细'}
          {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
      </div>
      {failed ? (
        <div className="usage-note">
          用量读取失败 <button onClick={load}>重试</button>
        </div>
      ) : (
        <>
          {!open && (targeted || s.reports < s.count || s.cacheReports < s.reports) && (
            <div className="usage-note">
              {targeted && (
                <>
                  <span className="ellipsis" title={filters}>
                    已筛选　{filters}
                  </span>
                  <button onClick={reset}>清空筛选</button>
                </>
              )}
              {s.reports < s.count
                ? '仅 ' + s.reports + ' / ' + s.count + ' 次运行上报了 Token'
                : s.cacheReports < s.reports
                  ? '仅 ' + s.cacheReports + ' / ' + s.count + ' 次运行上报了缓存'
                  : ''}
            </div>
          )}
          {open && (
            <div className="usage-expanded">
              <div className="usage-filters">
                {!flow && (
                  <Select
                    aria-label="统计来源"
                    value={scope}
                    onChange={e => {
                      source(e.target.value as Scope)
                      pickAgent('')
                      pickModel('')
                    }}
                  >
                    {Object.entries(scopeLabels).map(([k, v]) => (
                      <option value={k} key={k}>
                        {v}
                      </option>
                    ))}
                  </Select>
                )}
                <Select
                  aria-label="筛选执行器"
                  value={agent}
                  onChange={e => {
                    pickAgent(e.target.value)
                    pickModel('')
                  }}
                >
                  <option value="">全部 Agent</option>
                  {agents.map(a => (
                    <option key={a} value={a}>
                      {names[a as UsageRow['agent']]}
                    </option>
                  ))}
                </Select>
                <Select aria-label="筛选模型" value={model} onChange={e => pickModel(e.target.value)}>
                  <option value="">全部模型</option>
                  {models.map(m => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </Select>
                {targeted && <button onClick={reset}>清空筛选</button>}
                <button className="usage-refresh" onClick={load} title="刷新用量">
                  <RefreshCcw size={13} />
                  刷新
                </button>
              </div>
              <UsageChart key={period + metric} rows={rows} metric={metric} range={period} now={now} />
              {s.count > 0 && (
                <>
                  <div className="usage-breakdown">
                    <ArrowDownToLine size={13} />
                    <span>输入 {rows.some(r => r.input !== undefined) ? num(s.input) : '—'}</span>
                    <span>输出 {rows.some(r => r.output !== undefined) ? num(s.output) : '—'}</span>
                    <span>缓存读取 {s.cacheReports ? num(s.read) : '—'}</span>
                    <span>并行去重耗时 {elapsed(s.wall)}</span>
                    {!!s.quoted && (
                      <span>
                        CLI 费用估算 {estimated(s.usd)}（{s.quoted}/{s.count} 次）
                      </span>
                    )}
                  </div>
                  <Details rows={rows} project={!!flow} now={now} metric={metric} />
                </>
              )}
              <p className="usage-foot">
                {flow ? '仅本需求' : '含已归档的需求与对话'}，按 Agent 运行次数统计。总耗时累加并行任务。
                {s.timed < s.count ? '不计入结束时间不明的运行。' : ''}Token 上报 {s.reports}/{s.count}{' '}
                次，缓存命中率按有缓存数据的 {s.cacheReports}{' '}
                次运行汇总，用缓存读取量除以输入总量。缺失数据以「—」显示。
              </p>
            </div>
          )}
        </>
      )}
    </section>
  )
}
