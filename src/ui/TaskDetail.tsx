import { ResolutionCard, ReleaseList } from './Resolution'
import { useState } from 'react'
import {
  ArrowRight,
  ChevronRight,
  FileCode2,
  ListChecks,
  LockKeyhole,
  MessageCircle,
  Settings2,
  Play,
  Compass,
  ClipboardList,
  Activity,
} from 'lucide-react'
import { type WorkItem, partTitle } from '../shared/task-graph'
import { botOf } from '../shared/bots'
import { describeExecution } from '../shared/execution'
import { blockers, linkedSpec, output, ownsRun, specItems } from '../shared/workflow'
import { names } from '../shared/types'
import { Button, cn, Dependency, Owner, StateTag, useStudio } from './ui'

export function TaskDetail({ task }: { task: WorkItem }) {
  const { flow: w, select, focus, open, exec, runs, changeTab, toast, settings } = useStudio()
  const { ticket: t, current: s, members } = task
  const blocked = blockers(w, s)
  const spec = specItems(linkedSpec(w, s, true))
  const covers = t.covers?.filter(n => spec[n - 1])
  const [busy, setBusy] = useState(false)
  const run = runs.find(r => ownsRun(s, r))
  const result = output(s)
    ?.replace(/\[TANDEM:(?:PASS|CHANGES|BLOCKED)\]/g, '')
    .trim()
  const running = s.status === 'running'
  const done = s.status === 'done'
  const review = s.status === 'waiting' || s.merge || done
  const launch = async () => {
    if (busy || running || blocked.length || review) return
    setBusy(true)
    try {
      await exec(s.id, '')
    } catch (e) {
      toast((e as Error).message, true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="task-detail">
        <div className="task-scope">
          <h3>
            <Compass size={16} />
            交付目标
          </h3>
          <p>{t.brief}</p>
        </div>
        <ResolutionCard step={s} />
        <ReleaseList steps={members} />
        <div className="task-now">
          <div className="row">
            <b className="grow">
              {done ? '交付已完成' : running ? '正在执行' : blocked.length ? '等待前置' : '当前步骤'}
              {!done && ' · ' + partTitle(s, t)}
            </b>
            {!s.merge && (
              <button
                className="task-config"
                onClick={() => open({ name: 'assign', id: s.id })}
                aria-label="设置任务执行者"
              >
                <Settings2 size={14} />
                分配 Bot
              </button>
            )}
          </div>
          <p>{s.merge ? '由你核对变更并合入工程' : botOf(s).name + ' · ' + describeExecution(settings, s)}</p>
          {s.feedback && <p className="task-warning">修改意见 · {s.feedback}</p>}
          {s.stale && <p className="task-warning">上游已变更，本步骤需要重新执行。</p>}
          {blocked.length > 0 && (
            <div className="task-blockers">
              {blocked.map(n => (
                <Dependency key={n.id} id={n.id} />
              ))}
            </div>
          )}
          {run && (
            <button className="task-last" onClick={() => select(s.id, 'events', run.id)}>
              <Activity size={14} />
              <span className="grow ellipsis">
                {running ? '运行中' : '最近运行'} · {names[run.agent]}
                {run.sourceName && ' · ' + run.sourceName}
                {run.model && ' / ' + run.model}
              </span>
              <ChevronRight size={14} />
            </button>
          )}
          {(s.lastError || run?.error) && !running && !done && !s.stale && (
            <p className="task-warning">{s.lastError || run?.error}</p>
          )}
          {result && !s.stale && !running && (
            <button onClick={() => changeTab('output')} className="task-result" title="查看完整产出">
              <span>{result.slice(0, 420)}</span>
              <ChevronRight size={14} />
            </button>
          )}
        </div>
        <section>
          <h3>
            <ListChecks size={16} />
            验收条件<span>{t.criteria.length}</span>
          </h3>
          <ol className="task-checks">
            {t.criteria.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ol>
        </section>
        {!!t.files?.length && (
          <section>
            <h3>
              <FileCode2 size={16} />
              预计改动<span>{t.files.length}</span>
            </h3>
            <div className="task-files">
              {t.files.map(f => (
                <code key={f}>{f}</code>
              ))}
            </div>
          </section>
        )}
        {!!covers?.length && (
          <details className="task-clauses">
            <summary>关联的 Spec 条款 · {covers.length}</summary>
            {covers.map(n => (
              <p key={n}>
                #{n}　{spec[n - 1]}
              </p>
            ))}
          </details>
        )}
        {members.length > 1 && (
          <section className="task-history">
            <h3>
              <ClipboardList size={16} />
              执行步骤
              <span>
                {members.filter(n => n.status === 'done').length}/{members.length}
              </span>
            </h3>
            {members.map(n => (
              <button
                key={n.id}
                className={cn('task-member', n.id === s.id && 'active')}
                onClick={() =>
                  select(
                    n.id,
                    n.status === 'running'
                      ? 'events'
                      : n.merge || n.status === 'done' || n.status === 'waiting'
                        ? 'output'
                        : 'chat',
                  )
                }
              >
                <span className="grow">
                  <b>{partTitle(n, t)}</b>
                  <Owner s={n} w={w} />
                </span>
                <StateTag w={w} s={n} plain />
                <ChevronRight size={14} />
              </button>
            ))}
          </section>
        )}
        {!blocked.length && s.deps.length > 0 && (
          <details className="task-clauses">
            <summary>本步骤的上游依据 · {s.deps.length}</summary>
            {s.deps.map(id => (
              <Dependency key={id} id={id} />
            ))}
          </details>
        )}
      </div>
      <div className="bottom-actions task-actions">
        <Button className="subtle" onClick={() => changeTab('chat')}>
          <MessageCircle size={15} />
          查看对话
        </Button>
        <span className="grow" />
        {blocked.length > 0 ? (
          <Button className="soft" onClick={() => focus(blocked[0].id)}>
            <LockKeyhole size={14} />
            查看前置
          </Button>
        ) : running ? (
          <Button className="soft" onClick={() => changeTab('events')}>
            查看动向
            <ArrowRight size={14} />
          </Button>
        ) : review ? (
          <Button className={done ? 'soft' : 'primary'} onClick={() => changeTab('output')}>
            {done ? '查看产出' : s.merge ? '核对合入' : '查看依据'}
            <ArrowRight size={14} />
          </Button>
        ) : (
          <Button className="primary" disabled={busy} onClick={launch}>
            <Play size={14} />
            {s.feedback ? '执行修改' : s.status === 'idle' ? '开始执行' : '重新执行'}
          </Button>
        )}
      </div>
    </>
  )
}
