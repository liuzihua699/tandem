import { workLabel, workTitle, visibleSteps, partTitle } from '../shared/task-graph'
import { useState } from 'react'
import {
  Files,
  FileText,
  ChevronRight,
  FolderOpen,
  Plus,
  Trash2,
  FileOutput,
  History,
  Download,
  Square,
  Search,
  GitFork,
  ArrowUpRight,
  Send,
} from 'lucide-react'
import { names } from '../shared/types'
import type { RunInfo } from '../shared/types'
import { latest, inputDependents, ownsRun, stagesOf, taskPhaseOf } from '../shared/workflow'
import {
  Button,
  Select,
  IconButton,
  api,
  Glyph,
  Owner,
  StateTag,
  AgentIcon,
  Empty,
  cn,
  when,
  chars,
  duration,
  useStudio,
} from './ui'
import { Delivery } from './Delivery'
import { DocumentLedger } from './Documents'
import { Toolbar } from './Canvas'
import { runStates } from './Trace'
import { sourceTitle } from './Intake'

export function PageContent() {
  const { flow: w, page, open, exportDoc, select, selected, panel, act, confirm, runs, runId } = useStudio()
  const [query, filter] = useState('')
  const [scope, setScope] = useState('all')
  const phases = stagesOf(w)
  if (page === 'delivery') return <Delivery />
  if (page === 'list')
    return (
      <>
        <Toolbar />
        <Steps />
      </>
    )
  const docs = page === 'documents',
    logs = page === 'runs'
  const matches = (...v: (string | undefined)[]) =>
    v.join(' ').toLowerCase().includes(query.trim().toLowerCase())
  const artifacts = w.steps.filter(
    s =>
      (scope === 'all' || scope === String(s.phase)) &&
      latest(s) &&
      matches(workLabel(w, s), s.id, latest(s)?.content),
  )
  const docsList = w.materials.filter(
    m =>
      (scope === 'all' || scope === (m.phase === undefined ? 'global' : String(m.phase))) &&
      matches(m.name, m.content, m.url),
  )
  const logsList = runs.filter(r => matches(r.title, names[r.agent], r.node, r.error, runStates[r.status]))
  const label = docs ? '需求资料' : logs ? '运行记录' : '产出物'
  const Icon = docs ? Files : logs ? History : FileOutput
  const count = docs ? docsList.length : logs ? logsList.length : artifacts.length
  async function remove(id: string) {
    const read = inputDependents(w, false, w.materials.find(m => m.id === id)?.phase).filter(
      n => n.status !== 'idle',
    ).length
    if (
      !(await confirm({
        title: '从工作流移除这份资料？',
        body:
          '磁盘原文件不受影响。' +
          (read ? '相关的 ' + read + ' 个节点需要重新执行，旧版输入仍保留在运行记录中。' : ''),
        danger: true,
        ok: '移除',
      }))
    )
      return
    await act({ type: 'removeMaterial', id })
  }
  const showRun = (r: RunInfo) =>
    w.steps.some(s => ownsRun(s, r)) ? select(r.node, 'events', r.id) : open({ name: 'preview', id: r.id })
  return (
    <div className="library">
      <div className="lib-head">
        <Icon size={21} />
        <h2 className="grow">{label}</h2>
        {docs ? (
          <Button
            className="primary"
            onClick={() =>
              open({ name: 'material', phase: Number.isInteger(Number(scope)) ? Number(scope) : undefined })
            }
          >
            <Plus size={15} />
            添加资料
          </Button>
        ) : (
          <Button onClick={() => exportDoc(undefined, logs)}>
            <Download size={15} />
            {logs ? '导出完整记录' : '导出交付文档'}
          </Button>
        )}
      </div>
      <div className="lib-body">
        {docs && (
          <div className="project-overview">
            <div className="row">
              <b className="grow">{w.name}</b>
              <Button className="small subtle" onClick={() => open({ name: 'project' })}>
                流程设置
                <ArrowUpRight size={14} />
              </Button>
            </div>
            <p>{w.goal || '尚未填写需求目标。可在流程设置中补充。'}</p>
            {w.repositories?.map(root => (
              <p key={root} className="path">
                附加研读 · {root}
              </p>
            ))}
            {!w.demo && (
              <button onClick={() => api({ cmd: 'open', what: 'project', flow: w.id })}>
                <FolderOpen size={14} />
                {w.root}
              </button>
            )}
          </div>
        )}
        {!docs && !logs && scope === 'all' && !query && <DocumentLedger />}
        <div className="list-head">
          <b className="grow">
            {docs ? '已导入' : logs ? '全部运行' : '节点产出'} · {count}
          </b>
          {!logs && (
            <Select
              aria-label="按阶段筛选"
              className="scope-filter"
              value={scope}
              onChange={e => setScope(e.target.value)}
            >
              <option value="all">全部阶段</option>
              {docs && <option value="global">全局资料</option>}
              {phases.map((v, i) => (
                <option key={i} value={i}>
                  {v}
                </option>
              ))}
            </Select>
          )}
          <div className="search-field">
            <Search size={15} />
            <input value={query} onChange={e => filter(e.target.value)} placeholder={'搜索' + label} />
          </div>
        </div>
        {docs &&
          docsList.map(m => (
            <div className="item-line" key={m.id}>
              <button onClick={() => open({ name: 'article', id: m.id })}>
                <span className="glyph blue">
                  <FileText size={18} />
                </span>
                <span className="item-name">
                  <b className="ellipsis">{m.name}</b>
                  <small className="ellipsis">
                    {m.phase === undefined ? '全局' : phases[m.phase]} ·{' '}
                    {m.from ? '来自 ' + m.from.flowName + ' · ' : ''}
                    {m.url && sourceTitle(m) + ' · '}
                    {chars(m.content)} · {when(m.at)}
                  </small>
                </span>
              </button>
              <IconButton title="从工作流移除" onClick={() => remove(m.id)}>
                <Trash2 />
              </IconButton>
            </div>
          ))}
        {logs &&
          logsList.map(r => (
            <div
              key={r.id}
              className={cn(
                'item-line',
                panel && r.id === (runId || runs.find(n => ownsRun(selected, n))?.id) && 'current',
              )}
            >
              <button onClick={() => showRun(r)}>
                <span
                  className={cn(
                    'glyph',
                    r.status === 'success' ? 'green' : r.status === 'error' ? 'red' : 'gray',
                  )}
                >
                  <AgentIcon agent={r.agent} size={19} />
                </span>
                <span className="item-name">
                  <b className="ellipsis">
                    {(() => {
                      const current = w.steps.find(s => ownsRun(s, r))
                      const past = w.archived.find(s => ownsRun(s, r))
                      return current
                        ? workLabel(w, current)
                        : '已归档 · ' + (past?.ticket ? past.ticket + ' · ' : '') + r.title
                    })()}
                  </b>
                  <small className="ellipsis">
                    {names[r.agent]} · {when(r.start)} {r.end && ' · ' + duration(r.start, r.end)}
                  </small>
                </span>
                <span
                  className={cn(
                    'badge',
                    r.status === 'running'
                      ? 'blue'
                      : r.status === 'cancelled'
                        ? 'orange'
                        : r.status === 'error'
                          ? 'red'
                          : 'gray',
                  )}
                >
                  {r.status === 'running' && <i className="blink" />}
                  {runStates[r.status]}
                </span>
                {r.status !== 'running' && <ChevronRight size={15} />}
              </button>
              {r.status === 'running' && (
                <IconButton title="停止执行" onClick={() => api({ cmd: 'stop', flow: w.id, id: r.node })}>
                  <Square />
                </IconButton>
              )}
            </div>
          ))}
        {!docs &&
          !logs &&
          artifacts.map(s => (
            <div className={cn('item-line', panel && s === selected && 'current')} key={s.id}>
              <button onClick={() => select(s.id, 'output')}>
                <Glyph s={s} />
                <span className="item-name">
                  <b className="ellipsis">{workLabel(w, s)}</b>
                  <small className="ellipsis">
                    {phases[s.phase]} · v{s.revisions.length} · {when(latest(s)!.at)} ·{' '}
                    {chars(latest(s)!.content)}
                  </small>
                </span>
                {s.stale ? <span className="badge orange">旧版本</span> : <StateTag s={s} w={w} plain />}
              </button>
              {s.status === 'done' && !s.stale && (
                <Button className="small subtle" onClick={() => open({ name: 'handoff', id: s.id })}>
                  <Send size={14} />
                  交付
                </Button>
              )}
              <IconButton title="导出产出" onClick={() => exportDoc(s.id)}>
                <Download />
              </IconButton>
            </div>
          ))}
        {!count && (
          <Empty icon={Icon} title={query ? '没有匹配的结果' : '暂无' + label}>
            <p>
              {query
                ? '尝试其他关键词。'
                : docs
                  ? '导入文档或粘贴文字，AI 会在研读时使用这些资料。'
                  : logs
                    ? '启动节点后可在这里查看每一次运行的动向和输入。'
                    : '完成节点后，产出及历史版本会出现在这里。'}
            </p>
          </Empty>
        )}
        {docs && (
          <div className="lib-hint">
            资料保留导入时的快照。阶段资料只提供给本阶段，变更会影响使用它的节点及下游。
          </div>
        )}
      </div>
    </div>
  )
}

function Steps() {
  const { flow: w, phase, select, selected, panel, changePhase, open } = useStudio()
  const phases = stagesOf(w)
  const visible = visibleSteps(w)
  const groups = phases.map((_, i) => visible.filter(s => s.phase === i))
  return (
    <div className="lib-body step-list">
      {groups.map(
        (list, i) =>
          (i === phase || phase === 'all') && (
            <section key={i}>
              <div className="group-label">
                <b>
                  {String(i + 1).padStart(2, '0')}　{phases[i]}
                </b>
                <small>
                  {list.filter(s => s.status === 'done').length} / {list.length}
                </small>
              </div>
              {!list.length && (
                <Empty
                  icon={GitFork}
                  title={i === taskPhaseOf(w) ? '确认计划后生成开发任务' : '这个阶段还没有节点'}
                >
                  {i === taskPhaseOf(w) ? (
                    <Button onClick={() => changePhase(w.steps.find(n => n.kind === 'plan')?.phase ?? 0)}>
                      前往任务计划
                    </Button>
                  ) : (
                    <Button onClick={() => open({ name: 'add', phase: i })}>添加节点</Button>
                  )}
                </Empty>
              )}
              {list.map(s => (
                <div className={cn('item-line', panel && s === selected && 'current')} key={s.id}>
                  <button onClick={() => select(s.id)}>
                    <Glyph s={s} />
                    <span className="item-name">
                      <b className="ellipsis">
                        {s.ticket && s.ticket + ' · '}
                        {workTitle(w, s)}
                      </b>
                      <small className="ellipsis">
                        {s.ticket
                          ? partTitle(
                              s,
                              w.tickets.find(t => t.id === s.ticket),
                            )
                          : s.skill
                            ? 'Matt / ' + s.skill
                            : s.kind === 'custom'
                              ? s.prompt || 'AI 任务'
                              : '人工确认'}
                      </small>
                    </span>
                    <Owner s={s} w={w} />
                    <StateTag s={s} w={w} />
                    <ChevronRight size={15} />
                  </button>
                </div>
              ))}
            </section>
          ),
      )}
    </div>
  )
}
