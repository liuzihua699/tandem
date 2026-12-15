import { workLabel, visibleSteps, taskGraph } from '../shared/task-graph'
import { useState } from 'react'
import { Usage } from './Usage'
import { DocumentLedger } from './Documents'
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock3,
  Download,
  FileCode2,
  Fingerprint,
  FolderOpen,
  GitFork,
  ListChecks,
  PanelTop,
  Play,
  ShieldCheck,
  Timer,
  Users,
} from 'lucide-react'
import {
  blockers,
  checklist,
  isManual,
  latest,
  needsVerdict,
  ready,
  specItems,
  stagesOf,
  taskPhaseOf,
} from '../shared/workflow'
import { evidenceIndex, observed, assignedTo, activePlan } from '../shared/report'
import type { Step } from '../shared/types'
import { names } from '../shared/types'
import { Button, Empty, Glyph, IconButton, StateTag, cn, duration, state, useStudio } from './ui'

import { ReleaseList } from './Resolution'
import { isExecution, needsChoice, pendingReason } from '../shared/resolution'
export function Delivery() {
  const { flow: w, settings, open, changePhase, exportDoc, runs, focus, select } = useStudio()
  const [showAll, toggle] = useState(false)
  const [filter, choose] = useState<'all' | 'open' | 'proof'>('all')
  const steps = visibleSteps(w),
    live = steps.filter(s => s.status === 'running')
  const finished = steps.filter(s => s.status === 'done').length
  const eligible = ready(w)
  const issues = steps.filter(
    s =>
      !blockers(w, s).length &&
      (s.status === 'waiting' ||
        s.status === 'error' ||
        s.status === 'cancelled' ||
        (s.status === 'idle' && (isManual(s) || s.feedback || s.kind === 'challenge'))),
  )
  const technical = issues.filter(n => isExecution(n) && !needsChoice(n))
  const attention = issues.filter(n => !technical.includes(n))
  const spec = steps.find(n => n.kind === 'spec'),
    clauses = specItems(spec)
  const assignment = assignedTo(w, spec)
  const assigned = new Set(assignment.flatMap(t => t.covers || []))
  const checks = checklist(w)
  const checked = checks.filter(c => w.checks.includes(c.key)).length
  const accept = steps.find(n => n.kind === 'accept')
  const { tasks } = taskGraph(w)
  const done = tasks.filter(t => t.current.status === 'done').length
  const progress = steps.length ? Math.round((finished / steps.length) * 100) : 0
  const current = evidenceIndex(w, runs)
  const gates = w.steps.filter(n => needsVerdict(n) || n.merge)
  const missing = (n: Step) => {
    const r = current(n)
    return !!n.proofIssue || (!w.demo && !n.merge && n.status === 'done' && !r?.evidence?.results)
  }
  const visible = gates.filter(n =>
    filter === 'open' ? n.status !== 'done' : filter === 'proof' ? missing(n) : true,
  )
  const investigations = runs.filter(r => r.followUpOf).length
  const reworks = w.exchanges?.filter(e => e.revision).length ?? 0
  return (
    <div className="library delivery">
      <div className="lib-head">
        <PanelTop size={21} />
        <h2 className="grow">交付总览</h2>
        <Button className="subtle" onClick={() => open({ name: 'resources' })}>
          <FolderOpen size={15} />
          阶段交付
        </Button>
        <Button onClick={() => exportDoc()}>
          <Download size={14} />
          导出交付文档
        </Button>
      </div>
      <div className="lib-body">
        <div className="delivery-headline">
          <div className="grow">
            <small>
              {w.origin || '四步开发法'}　/　{w.demo ? '本地演练' : w.isolated ? '隔离并行实施' : '共享工程'}
            </small>
            <h1>{w.name}</h1>
          </div>
          <Button onClick={() => changePhase('all')} className="soft">
            <GitFork size={15} />
            查看全流程
            <ArrowUpRight size={14} />
          </Button>
        </div>
        <div className="delivery-numbers">
          <div>
            <span>
              <ListChecks size={15} />
              节点进度
            </span>
            <b>{progress}%</b>
            <small>
              {finished} / {steps.length} 已完成
            </small>
          </div>
          <div>
            <span>
              <Play size={14} />
              正在运行
            </span>
            <b>
              {live.length + (w.exchanges?.filter(e => !e.followUpOf && e.status === 'running').length ?? 0)}
              <em> / {settings.concurrency}</em>
            </b>
            <small>{eligible.filter(n => !isManual(n) && n.kind !== 'challenge').length} 个就绪节点</small>
          </div>
          <div>
            <span>
              <Clock3 size={15} />
              待处理
            </span>
            <b className={issues.length ? 'pending' : ''}>{issues.length}</b>
            <small>{issues.filter(n => n.merge).length} 项待合入</small>
          </div>
          <div>
            <span>
              <ShieldCheck size={15} />
              人工验收
            </span>
            <b>
              {checks.length ? checked : '—'}
              {checks.length > 0 && <em> / {checks.length}</em>}
            </b>
            <small>{accept?.status === 'done' ? '已签收' : accept ? '验收条款' : '未设置验收节点'}</small>
          </div>
        </div>
        <Usage key={w.id} flow={w.id} />
        {[attention, technical].map(
          (queue, i) =>
            !!queue.length && (
              <div className={cn('work-queue', i === 1 && 'technical-queue')} key={i}>
                <div className="row">
                  <CircleAlert size={16} />
                  <b className="grow">{i === 0 ? '需要你处理' : '技术排查与验证'}</b>
                  {queue.length > 3 && (
                    <button onClick={() => toggle(!showAll)}>
                      {showAll ? '收起' : '查看全部 ' + queue.length}
                      <ChevronDown size={14} />
                    </button>
                  )}
                </div>
                {queue.slice(0, showAll ? undefined : 3).map(n => (
                  <button key={n.id} onClick={() => focus(n.id)}>
                    <span className="ellipsis grow" title={workLabel(w, n)}>
                      {pendingReason(n)?.summary || workLabel(w, n)}
                    </span>
                    <StateTag w={w} s={n} plain />
                    <ArrowRight size={14} />
                  </button>
                ))}
              </div>
            ),
        )}
        <ReleaseList expanded />
        <section className="delivery-section">
          <div className="row delivery-title">
            <h3 className="grow">阶段进度</h3>
            {w.tickets.length > 0 && (
              <small>
                {activePlan(w) ? '任务完成 ' : '计划待确认 · 旧任务 '}
                {done}/{tasks.length}
                {investigations > 0 && '　·　自动排查 ' + investigations + ' 次'}　·　审查返修 {reworks} 次
              </small>
            )}
          </div>
          {stagesOf(w).map((name, i) => {
            const group = steps.filter(n => n.phase === i)
            const count = group.filter(n => n.status === 'done').length
            return (
              <div className="stage-summary" key={i}>
                <button onClick={() => changePhase(i)} title={name}>
                  <b>{String(i + 1).padStart(2, '0')}</b>
                  <span className="ellipsis">{name}</span>
                </button>
                <div className="node-marks">
                  {group.map(n => (
                    <button
                      key={n.id}
                      onClick={() => focus(n.id)}
                      title={workLabel(w, n) + ' · ' + state(w, n).label}
                      aria-label={'定位 ' + workLabel(w, n)}
                      className={cn('progress-mark', n.status, issues.includes(n) && 'decision-needed')}
                    />
                  ))}
                  {!group.length && (
                    <small>{i === taskPhaseOf(w) && !w.tickets.length ? '等待任务拆分' : '暂无节点'}</small>
                  )}
                </div>
                <span>
                  {count}/{group.length}
                </span>
                <button className="data-link" onClick={() => open({ name: 'resources', phase: i })}>
                  <span>{w.materials.filter(m => m.phase === i).length} 份资料</span>{' '}
                  {group.filter(n => latest(n) && !n.stale).length} 项产物
                  <ChevronRight size={13} />
                </button>
              </div>
            )
          })}
        </section>
        <DocumentLedger />
        {!!clauses.length && spec && (
          <section className="delivery-section">
            <div className="row delivery-title">
              <h3 className="grow">Spec 条款追踪</h3>
              <small>
                关联任务 {clauses.filter((_, i) => assigned.has(i + 1)).length}/{clauses.length}
              </small>
              <button className="inline-link" onClick={() => select(spec.id, 'output')}>
                {w.signed === latest(spec)?.id ? '已签署' : '查看'} v{spec.revisions.length}
                <ArrowUpRight size={13} />
              </button>
            </div>
            {clauses.map((text, i) => {
              const tickets = assignment.filter(t => t.covers?.includes(i + 1))
              return (
                <div key={i} className="proof-row">
                  <small>#{i + 1}</small>
                  <span className="grow path">{text}</span>
                  <div className="clause-links">
                    {tickets.map(t => {
                      const nodes = steps.filter(n => n.ticket === t.id)
                      const target = nodes.find(n => n.status !== 'done') ?? nodes.at(-1)
                      return target ? (
                        <button key={t.id} title={t.title} onClick={() => focus(target.id)}>
                          {target.status === 'done' && <Check size={11} />}
                          {t.id}
                        </button>
                      ) : null
                    })}
                    {!tickets.length && <small>未关联</small>}
                  </div>
                  {w.checks.includes('spec-' + i) ? (
                    <CircleCheck size={16} color="var(--accent)" />
                  ) : (
                    <Clock3 size={15} color="var(--sub)" />
                  )}
                </div>
              )
            })}
          </section>
        )}
        {gates.length > 0 && (
          <section className="delivery-section">
            <div className="row delivery-title">
              <h3 className="grow">验证与合入证据</h3>
              <div className="batch-views">
                {(['all', 'open', 'proof'] as const).map((k, i) => (
                  <button key={k} className={filter === k ? 'on' : ''} onClick={() => choose(k)}>
                    {['全部', '未完成', '待核查'][i]}
                  </button>
                ))}
              </div>
            </div>
            <p className="hint">完成状态来自节点规则。工具记录用于核对执行过程，待核查列出证据不足的结果。</p>
            {visible.map(n => {
              const r = current(n)
              return (
                <div key={n.id} className="proof-row">
                  <button
                    className="grow"
                    onClick={() => select(n.id, r && !n.merge ? 'events' : 'output', r?.id)}
                  >
                    <Glyph s={n} size="sm" />
                    <span className="item-name">
                      <b className="ellipsis">{workLabel(w, n)}</b>
                      <small className={cn('ellipsis', missing(n) && 'warn-text')}>
                        {n.merge
                          ? n.status === 'done'
                            ? '由本人核对'
                            : '等待合入'
                          : (r ? names[r.agent] + ' · ' : '') + observed(r)}
                      </small>
                    </span>
                  </button>
                  {r?.end && (
                    <small className="evidence-duration">
                      <Timer size={12} />
                      {duration(r.start, r.end)}
                    </small>
                  )}
                  <StateTag s={n} w={w} plain />
                  <IconButton title="查看节点产出" onClick={() => select(n.id, 'output')}>
                    <FileCode2 size={15} />
                  </IconButton>
                </div>
              )
            })}
            {!visible.length && <Empty title="当前筛选下没有节点" icon={Fingerprint} />}
          </section>
        )}
        {Boolean(w.exchanges?.length) && (
          <section className="delivery-section">
            <div className="row delivery-title">
              <Users size={15} />
              <h3 className="grow">最近协作</h3>
              <small>{w.exchanges!.length} 次</small>
            </div>
            {w
              .exchanges!.slice(-5)
              .reverse()
              .map(q => {
                const n = w.steps.find(n => n.id === q.from && n.instanceId === q.fromInstance)
                return (
                  <button
                    key={q.id}
                    className="ref-row"
                    onClick={() => (n ? select(n.id, 'collab') : open({ name: 'preview', id: q.id }))}
                  >
                    <span className="ellipsis">{q.fromTitle}</span>
                    <ArrowRight size={13} />
                    <span className="grow ellipsis">{q.toTitle}</span>
                    <small>
                      {q.revision
                        ? '审查退回'
                        : q.status === 'success'
                          ? '已回复'
                          : q.status === 'running'
                            ? '等待回复'
                            : '未完成'}
                    </small>
                    <ChevronRight size={14} />
                  </button>
                )
              })}
          </section>
        )}
      </div>
    </div>
  )
}
