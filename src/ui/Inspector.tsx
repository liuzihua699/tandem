import { partTitle, workTitle, workLabel, taskGraph } from '../shared/task-graph'
import { DocumentsBar } from './Documents'
import { linkValue } from '../shared/mcp'
import { confirmsDocuments, workspaceOf, materialsFor } from '../shared/workflow'
import { useState, useEffect, useRef } from 'react'
import {
  ArrowUp,
  ArrowRight,
  Square,
  Settings2,
  ChevronDown,
  ChevronRight,
  FileText,
  X,
  Expand,
  Shrink,
  LockKeyhole,
  LoaderCircle,
  AlertTriangle,
  Sparkles,
  History,
  RotateCcw,
  Braces,
  Eye,
  CornerUpLeft,
  PenLine,
} from 'lucide-react'
import { describeExecution } from '../shared/execution'
import { botOf } from '../shared/bots'
import { names } from '../shared/types'
import type { Trace, RunInfo, Run, Message } from '../shared/types'
import { Collaboration } from './Collaboration'
import {
  blockers,
  stagesOf,
  executor,
  isWrite,
  isManual,
  invalidated,
  needsVerdict,
  ownsRun,
} from '../shared/workflow'
import { defaultsFor } from '../shared/prompts'
import {
  cn,
  api,
  Button,
  CopyButton,
  IconButton,
  Markdown,
  AgentIcon,
  StateTag,
  Dependency,
  Glyph,
  STEP,
  useStudio,
  time,
  duration,
} from './ui'
import type { Tab } from './ui'
import { Activity, Context } from './Trace'
import { ReleaseList, ResolutionCard } from './Resolution'
import { isExecution, revisionText } from '../shared/resolution'
import { Output } from './Output'
import { TaskDetail } from './TaskDetail'
import { MergePanel } from './MergePanel'

const tabs: [Tab, string][] = [
  ['task', '任务'],
  ['chat', '对话'],
  ['events', '动向'],
  ['context', '上下文'],
  ['output', '产出'],
  ['collab', '协作'],
]
export function draftKey(flow: string, id: string) {
  return 'draft/' + flow + '/' + id
}
export function useDraft(key: string, value = '') {
  const [text, set] = useState(() => localStorage.getItem(key) ?? value)
  useEffect(() => {
    set(localStorage.getItem(key) ?? value)
  }, [key])
  const update = (v: string) => {
    set(v)
    if (v) localStorage.setItem(key, v)
    else localStorage.removeItem(key)
  }
  return [text, update] as const
}
export function Inspector() {
  const {
    flow: w,
    tab,
    changeTab,
    select,
    selected: s,
    setPanel,
    setWide,
    wide,
    open,
    runs,
    runId,
    settings,
  } = useStudio()
  const task = s.ticket ? taskGraph(w).all.find(t => t.ticket.id === s.ticket) : undefined
  // While the operator is looking at a whole delivery, follow its next step.
  // Explicit conversation, output and history tabs stay on the selected step.
  useEffect(() => {
    if (tab === 'task' && task && s.id !== task.current.id) select(task.current.id, 'task')
  }, [tab, s.id, task?.current.id])
  const boxId = s.bot?.sandbox ?? s.sandbox
  const box = settings.sandboxes.find(v => v.id === boxId)
  const list = runs.filter(r => ownsRun(s, r))
  const activeRun = list.find(r => r.id === runId) || list[0]
  const [lastTrace, setLast] = useState<Trace>()
  useEffect(() => {
    setLast(undefined)
    if (!s.runId || s.status !== 'running') return
    let alive = true
    const meaningful = (t: Trace) => !['usage', 'session'].includes(t.kind)
    const off = window.tandem.listen(n => {
      if (n.kind === 'trace' && n.runId === s.runId && meaningful(n.event)) setLast(n.event)
    })
    // Restore the current action when opening a running node mid-command.
    void api<Run>({ cmd: 'runInfo', id: s.runId })
      .then(r => {
        if (alive) setLast(current => current ?? r.events.filter(meaningful).at(-1))
      })
      .catch(() => {})
    return () => {
      alive = false
      off()
    }
  }, [s.runId, s.status])
  const deps = blockers(w, s)
  const onAir = s.status === 'running'
  const linkDocs =
    s.kind === 'read' && !w.demo ? materialsFor(w, s).filter(m => m.sourceType === 'link' && m.url) : []
  const linked = linkDocs.filter(m => box?.grants?.some(g => g.reader && linkValue(m.url!, g.reader))).length
  const hasReader = settings.sandboxes.some(b => b.grants?.some(g => g.reader))
  return (
    <section className={cn('inspector', task && 'has-work')} aria-label="节点详情">
      <div className="inspector-heading">
        <Glyph s={s} />
        <div className="grow">
          <div className="h-top">
            <h2 title={workTitle(w, s)} className="ellipsis">
              {workTitle(w, s)}
            </h2>
          </div>
          <div className="node-caption">
            <StateTag w={w} s={s} plain />
            <span>·</span>
            {task && (
              <span className="ellipsis">
                {task.ticket.id} · {partTitle(s, task.ticket)}
              </span>
            )}
            {boxId ? (
              <button title="查看沙箱设置" onClick={() => open({ name: 'settings', tab: 'sandboxes' })}>
                {'沙箱 · ' + (box?.name || '不可用')}
              </button>
            ) : task ? null : s.skill ? (
              <button title="查看内置技能" onClick={() => open({ name: 'skills', skill: s.skill })}>
                Matt / {s.skill}
              </button>
            ) : (
              <span>{stagesOf(w)[s.phase]}</span>
            )}
          </div>
        </div>
        <div className="panel-tools">
          {!s.merge && (
            <IconButton title="节点设置" onClick={() => open({ name: 'edit', id: s.id })}>
              <Settings2 />
            </IconButton>
          )}
          <IconButton title={wide ? '还原面板' : '展开面板'} onClick={() => setWide(!wide)}>
            {wide ? <Shrink /> : <Expand />}
          </IconButton>
          <IconButton
            title="收起节点详情"
            onClick={() => {
              setPanel(false)
              setWide(false)
            }}
          >
            <X />
          </IconButton>
        </div>
      </div>
      <div className="tabbar">
        {tabs
          .filter(([key]) => key !== 'task' || task)
          .map(([key, title]) => (
            <button key={key} className={cn('tab', tab === key && 'active')} onClick={() => changeTab(key)}>
              {title}
              {key === 'events' && onAir ? (
                <i className="blink" />
              ) : key === 'output' && !!s.revisions.length ? (
                <em>{s.revisions.length}</em>
              ) : null}
            </button>
          ))}
      </div>
      {tab === 'chat' && !!linkDocs.length && !onAir && s.status !== 'done' && (
        <div className={cn('mcp-notice', linked && 'enabled')}>
          <div className="row">
            <FileText size={15} />
            <b className="grow">
              {linkDocs.length} 份链接资料 · {linked ? linked + ' 份可通过 MCP 读取' : '未保存正文'}
            </b>
            <button
              className="text-action"
              onClick={() =>
                open(
                  hasReader && !linked
                    ? { name: 'assign', id: s.id }
                    : { name: 'settings', tab: 'sandboxes' },
                )
              }
            >
              {hasReader && !linked ? '选择沙箱' : '配置沙箱'}
            </button>
          </div>
          <div className="mcp-files">
            {linkDocs.map(m => (
              <button key={m.id} title={m.name} onClick={() => open({ name: 'article', id: m.id })}>
                <span className="grow ellipsis">{m.name}</span>
                <span>查看并读取正文</span>
                <ChevronRight size={13} />
              </button>
            ))}
          </div>
        </div>
      )}
      {onAir && <Running run={list.find(r => r.id === s.runId)} last={lastTrace} />}
      {tab === 'task' && task ? (
        <TaskDetail key={task.ticket.id} task={task} />
      ) : tab === 'events' ? (
        <Activity runs={list} active={activeRun} />
      ) : tab === 'context' ? (
        <Context runs={list} active={activeRun} />
      ) : tab === 'output' ? (
        s.merge ? (
          <MergePanel />
        ) : (
          <Output />
        )
      ) : tab === 'collab' ? (
        <Collaboration />
      ) : (
        <Chat />
      )}
      {deps.length > 0 && tab !== 'task' && tab !== 'context' && tab !== 'events' && tab !== 'collab' ? (
        <div className="blocked">
          <p>
            <LockKeyhole size={13} />
            请先完成前置节点
          </p>
          {deps.map(n => (
            <Dependency key={n.id} id={n.id} />
          ))}
        </div>
      ) : null}
    </section>
  )
}

function Running({ run, last }: { run?: RunInfo; last?: Trace }) {
  const { flow, selected: s, select } = useStudio()
  const [now, set] = useState(Date.now())
  useEffect(() => {
    const i = setInterval(() => set(Date.now()), 1000)
    return () => clearInterval(i)
  }, [])
  return (
    <div className="running-strip">
      <LoaderCircle className="spin" size={15} />
      <button className="grow ellipsis" title={last?.title} onClick={() => select(s.id, 'events', s.runId)}>
        {last?.title || '正在启动执行器'}
      </button>
      <small>{run ? duration(run.start, now) : ''}</small>
      <IconButton title="停止执行" onClick={() => api({ cmd: 'stop', flow: flow.id, id: s.id })}>
        <Square size={13} fill="currentColor" />
      </IconButton>
    </div>
  )
}
function Talk({ m }: { m: Message }) {
  const { selected: s, select, flow, changeTab } = useStudio()
  if (m.role === 'notice')
    return (
      <div className="notice">
        <span />
        {m.text}
        <span />
      </div>
    )
  const human = m.role === 'human',
    agent = m.agent || executor(flow, s)
  const r = !human && m.runId ? s.revisions.find(row => row.runId === m.runId) : undefined
  return (
    <article className={cn('talk', human ? 'mine' : 'theirs')}>
      <div className="who">
        <span className="avatar">
          <AgentIcon agent={human ? 'user' : agent} size={15} />
        </span>
        <b>{human ? '我' : names[agent]}</b>
        <small>{time(m.at)}</small>
        <span className="grow" />
        <div className="message-tools">
          {!human && m.runId && (
            <IconButton title="查看本次动向" onClick={() => select(s.id, 'events', m.runId)}>
              <History />
            </IconButton>
          )}
          <CopyButton text={r?.report ? revisionText(r) : m.text} />
        </div>
      </div>
      <div className="bubble">
        {human ? (
          <div className="mine-text">{m.text}</div>
        ) : s.kind === 'plan' && m.text.includes('"tickets"') ? (
          <button className="plan-msg" onClick={() => select(s.id, 'output', m.runId)}>
            <GitSummary />
            <span>已生成任务清单</span>
            <ChevronRight size={16} />
          </button>
        ) : (
          <Markdown text={m.text} />
        )}
      </div>
      {!human && s.kind === 'meeting' && s.status === 'waiting' && (
        <Button
          className="small subtle"
          onClick={() => {
            localStorage.setItem(
              'artifact/' + flow.id + '/' + s.id + '/' + (s.revisions.at(-1)?.id || 'first'),
              m.text,
            )
            changeTab('output')
          }}
        >
          <PenLine size={13} />
          采用为会议草稿
        </Button>
      )}
    </article>
  )
}
function GitSummary() {
  return <Braces size={17} />
}
const intro: Record<string, string> = {
  repository: '我会只读分析这一份仓库，列出和需求相关的模块、调用链与测试，并把结论交给提问节点。',
  document: '将依据主 Spec 独立起草这份文档，确认后交给统一签署节点。',
  read: '我会先读导入的文档，整理理解、假设与疑点。此时我看不到你的会议笔记。',
  meeting: '这是你的记录区。可以请 Agent 帮忙梳理，再到「产出」里保存你确认的版本。',
  ask: '我会结合文档和会议笔记，每次问一个需要你决定的问题，并给出建议和理由。',
  challenge: '轮到你出题了。挑一个你和产品经理讨论过的例外，先别说答案，看看 AI 怎么推演。',
  spec: '把两轮问答整理成可审阅的规格，反问过的场景会写入验收条件。',
  plan: '按可独立验收的功能、接口或组件横向拆分。每项包含实施和测试要求，确认后在任务图中展开。',
  sign: '可以先请 Agent 对照检查 Spec 和配套文档，再由你在「产出」中确认。',
  accept: '对照签署版 Spec 和集成结果验证实际行为。人工签收在「产出」中完成。',
}
export function Chat() {
  const { flow: w, selected: s, open, changeTab, exec, act, advance, settings } = useStudio()
  const selectedModel = s.bot?.model ?? s.model
  const [text, setText] = useDraft(draftKey(w.id, s.instanceId || s.id))
  const [submitting, setSubmitting] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const history = useRef<HTMLDivElement>(null)
  const valid = s.messages.slice(s.startIndex),
    replies = valid.filter(m => m.role === 'ai').length
  const ready = !s.merge && s.status !== 'running' && s.status !== 'done' && !blockers(w, s).length
  const agent = executor(w, s)
  const required = s.kind === 'challenge' || (s.kind === 'ask' && !!replies)
  const error = ['error', 'cancelled'].includes(s.status)
  const previous = valid.filter(m => m.role === 'human').at(-1)
  const launchLabel: Record<string, string> = {
    read: '开始研读',
    repository: '研读仓库',
    document: '生成文档',
    ask: '开始提问',
    spec: '生成 Spec',
    plan: '生成任务清单',
    review: '开始审查',
    test: '编写测试',
    build: '开始实现',
    verify: '运行验证',
    sign: '检查需求文档',
    accept: '核对交付证据',
  }
  const placeholder =
    s.kind === 'challenge'
      ? '提出一个场景，检验 AI 的理解…'
      : s.kind === 'ask'
        ? '回复 AI，补充业务规则…'
        : '发消息，或补充本次指令…'
  const samples =
    s.kind === 'ask'
      ? replies === 1
        ? '可以，修改后要重新提交审核。'
        : '没有其他疑问了。'
      : s.kind === 'challenge'
        ? '新版已提交，旧版才获批。新版算通过吗？'
        : ''
  useEffect(() => {
    const element = history.current
    if (element) element.scrollTop = element.scrollHeight
  }, [s.id, s.messages.length, s.status])
  useEffect(() => {
    if (area.current) {
      area.current.style.height = '0px'
      area.current.style.height = Math.min(174, Math.max(60, area.current.scrollHeight)) + 'px'
    }
  }, [text, s.id])
  async function submit(value = text) {
    if (!ready || submitting) return
    setSubmitting(true)
    try {
      if (await exec(s.id, value)) setText('')
    } finally {
      setSubmitting(false)
    }
  }
  async function finish() {
    if (confirmsDocuments(w, s)) return open({ name: 'documents', confirmId: s.id })
    const updated = await act({ type: 'approve', id: s.id })
    advance(updated, s.id)
  }
  const ticket = w.tickets.find(t => t.id === s.ticket)
  const canFinish =
    !s.feedback &&
    s.status === 'waiting' &&
    ((s.kind === 'ask' && replies > 1) ||
      (s.kind === 'challenge' && replies > 0) ||
      (s.kind === 'custom' && !needsVerdict(s)))
  return (
    <>
      <div ref={history} className="chat-body">
        {s.kind === 'repository' && !w.demo && (
          <div className="documents-bar">
            <b>只读仓库</b>
            <p className="path">{workspaceOf(w, s)}</p>
            <button className="text-action" onClick={() => open({ name: 'project' })}>
              管理代码仓库
            </button>
          </div>
        )}
        {s.document && (
          <div className="ticket-intro">
            <b>{s.document.name}</b>
            <p>{s.document.brief}</p>
          </div>
        )}
        {['spec', 'sign'].includes(s.kind) && <DocumentsBar step={s} />}
        {s.merge && (
          <Button className="soft fill" onClick={() => changeTab('output')}>
            核对隔离区差异
            <ArrowRight size={14} />
          </Button>
        )}
        {ticket && (
          <div className="ticket-intro">
            <b>
              {ticket.id} · {ticket.title}
            </b>
            <p>{ticket.brief}</p>
            {ticket.criteria.map((c, i) => (
              <small key={i}>· {c}</small>
            ))}
          </div>
        )}
        {s.feedback && (
          <div className="warning-block">
            <b>修改意见</b>
            <p>{s.feedback}</p>
          </div>
        )}
        {s.deps.length > 0 && s.status === 'waiting' && s.kind === 'custom' && !needsVerdict(s) && (
          <Button className="subtle small" onClick={() => open({ name: 'feedback', id: s.id })}>
            <CornerUpLeft size={14} />
            退回上游
          </Button>
        )}
        {s.startIndex > 0 && (
          <details className="old-messages">
            <summary>之前的记录 · {s.startIndex} 条</summary>
            {s.messages.slice(0, s.startIndex).map(m => (
              <Talk key={m.id} m={m} />
            ))}
          </details>
        )}
        {!s.merge && !valid.length && (
          <div className="intro">
            <Glyph s={s} size="lg" />
            <h3>{STEP[s.kind].role}</h3>
            <p>{s.prompt || intro[s.kind] || defaultsFor[s.kind]}</p>
            {ready && s.kind === 'read' && !w.materials.length && (
              <Button onClick={() => open({ name: 'material' })}>添加需求资料</Button>
            )}
            {ready && !required && s.kind !== 'meeting' && (
              <Button className="soft" disabled={submitting} onClick={() => submit()}>
                <Sparkles size={15} />
                {launchLabel[s.kind] || '开始执行'}
              </Button>
            )}
            {isManual(s) && (
              <Button onClick={() => changeTab('output')}>
                前往{STEP[s.kind].role}
                <ArrowRight size={14} />
              </Button>
            )}
          </div>
        )}
        {valid.map(m => (
          <Talk key={m.id} m={m} />
        ))}
        {s.status === 'running' && (
          <div className="pending">
            <i />
            <i />
            <i />
          </div>
        )}
        {error && (
          <div className="error-box">
            <AlertTriangle size={15} />
            <div className="grow">
              本次执行未完成，详情见动向。
              <div className="row">
                <button onClick={() => changeTab('events')}>查看错误</button>
                <button onClick={() => open({ name: 'assign', id: s.id })}>切换执行器</button>
                {previous && <button onClick={() => submit(previous.text)}>重试</button>}
              </div>
            </div>
          </div>
        )}
        {s.status === 'waiting' && ['plan', 'document', 'spec'].includes(s.kind) && (
          <Button className="soft fill" onClick={() => changeTab('output')}>
            <FileText size={15} />
            {s.kind === 'document' ? '审阅文档' : s.kind === 'spec' ? '审阅 Spec' : '审阅任务清单'}
            <ChevronRight size={14} />
          </Button>
        )}
        {s.status === 'done' && <ReleaseList steps={[s]} />}
        <ResolutionCard
          step={s}
          fill={value => {
            if (value) setText(text.trim() ? text + '\n' + value : value)
            area.current?.focus()
          }}
        />
        {s.status === 'waiting' && needsVerdict(s) && !isExecution(s) && (
          <Button className="soft fill" onClick={() => changeTab('output')}>
            核查结果或退回修改
            <ChevronRight size={14} />
          </Button>
        )}
      </div>
      {ready && (
        <div className="composer-zone">
          {w.demo && !!samples && (
            <button
              className="sample-fill"
              onClick={() => {
                setText(samples)
                area.current?.focus()
              }}
            >
              <PenLine size={13} />
              {s.kind === 'challenge' ? '填入示例场景' : '填入示例回答'}
            </button>
          )}
          <div className="composer">
            <textarea
              value={text}
              ref={area}
              onChange={e => setText(e.target.value)}
              placeholder={placeholder}
              maxLength={150000}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  if (!required || text.trim()) void submit()
                }
              }}
            />
            <div className="composer-tools">
              <button
                title="分配 Bot 和执行器"
                className="agent-switch"
                onClick={() => open({ name: 'assign', id: s.id })}
              >
                <AgentIcon agent={agent} />
                <span
                  className="ellipsis"
                  title={botOf(s).name + ' · ' + (w.demo ? names[agent] : describeExecution(settings, s))}
                >
                  {botOf(s).name} · {names[agent]}
                  {!w.demo && selectedModel ? ' / ' + selectedModel : ''}
                </span>
                <ChevronDown size={13} />
              </button>
              <span className="grow" />
              <button
                title="预览发给执行器的完整输入"
                className="access"
                onClick={() => changeTab('context')}
              >
                <Eye size={13} />
                {w.demo ? '演练' : isWrite(s) ? '可写' : agent === 'opencode' ? '计划模式' : '只读'}
              </button>
              <IconButton
                title="发送"
                disabled={submitting || (!!required && !text.trim())}
                className="send"
                onClick={() => submit()}
              >
                <ArrowUp />
              </IconButton>
            </div>
          </div>
          {canFinish ? (
            <Button className="primary fill finish" onClick={finish}>
              {s.kind === 'ask' ? '完成提问' : s.kind === 'challenge' ? '完成反问' : '确认产出'}
              <ArrowRight size={15} />
            </Button>
          ) : (
            <p className="composer-tip">
              {w.demo ? '固定示例，不调用真实模型' : 'Enter 发送 · Shift + Enter 换行'}
            </p>
          )}
        </div>
      )}
      {s.status === 'done' && <Complete />}
    </>
  )
}
export function Complete() {
  const { flow: w, selected: s, confirm, act, open, changeTab, focus } = useStudio()
  const children = w.steps.filter(c => c.deps.includes(s.id))
  const first = children.find(t => t.status !== 'done') || children[0]
  const dest = (first && blockers(w, first)[0]) || first
  async function reopen() {
    const count = invalidated(w, s.id).length - 1
    if (
      !(await confirm({
        title: '重新打开「' + workLabel(w, s) + '」？',
        body:
          count > 0
            ? '将使 ' + count + ' 个相关下游节点变为待重新执行。原有消息和产出会保留，本操作不会撤销代码。'
            : '可以继续与执行器沟通。已保存的对话与产出仍会保留。',
        ok: '重新打开',
      }))
    )
      return
    await act({ type: 'reopen', id: s.id })
    changeTab(isManual(s) ? 'output' : 'chat')
  }
  return (
    <div className="bottom-actions">
      {!s.merge && (
        <Button className="subtle" onClick={reopen}>
          <RotateCcw size={14} />
          重新打开
        </Button>
      )}
      {!!s.deps.length && (
        <Button className="small subtle" onClick={() => open({ name: 'feedback', id: s.id })}>
          <CornerUpLeft size={13} />
          退回
        </Button>
      )}
      <div className="grow" />
      {dest ? (
        <Button title={workLabel(w, dest)} onClick={() => focus(dest.id)}>
          {dest !== first ? '前置节点' : '下一节点'}
          <ArrowRight size={15} />
        </Button>
      ) : (
        <StateTag s={s} w={w} />
      )}
    </div>
  )
}
