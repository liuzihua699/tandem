import { useState, useEffect, useRef } from 'react'
import {
  ArrowUp,
  ArrowRight,
  FolderOpen,
  MessageSquarePlus,
  LoaderCircle,
  PencilLine,
  Square,
  Trash2,
  Activity as Pulse,
  ChevronDown,
  X,
  Check,
  FilePenLine,
  Eye,
  AlertTriangle,
  MessagesSquare,
  RotateCcw,
} from 'lucide-react'
import type { ChatInput, Trace, Run } from '../shared/types'
import { names } from '../shared/types'
import { cautious } from '../shared/catalog'
import { execution, problemWithChoice } from '../shared/execution'
import { BindingFields } from './Agents'
import type { Binding } from './Agents'
import { Button, IconButton, api, cn, useStudio, Markdown, CopyButton, AgentIcon, time } from './ui'
import { Activity } from './Trace'
import { useDraft } from './Inspector'
import { ArchiveAction } from './Archive'

export function DirectChat({ fresh, initial }: { fresh: boolean; initial?: ChatInput }) {
  const {
    flow: w,
    settings,
    runs,
    runId,
    probes,
    open,
    confirm,
    sync,
    exec,
    home,
    newChat,
    toast,
    summaries,
    chats,
  } = useStudio()
  const s = fresh ? undefined : w.steps[0]
  const [choice, update] = useState<Binding>(
    s
      ? {
          bot: s.bot,
          agent: s.agent || settings.defaultAgent,
          model: s.model,
          sandbox: s.sandbox,
          sourceId: s.sourceId,
          profileId: s.profileId,
        }
      : initial || {},
  )
  const [root, folder] = useState(s ? (w.chat?.bound ? w.root : '') : initial?.root || '')
  const [write, allow] = useState<boolean>(!!(s?.write ?? initial?.write))
  const [edit, setEdit] = useState(fresh)
  const [pendingBinding, markBinding] = useState(false)
  const [editing, rename] = useState(false)
  const [title, setTitle] = useState(fresh ? '新对话' : w.name)
  const [showEvents, events] = useState(false)
  const [prompt, set] = useDraft('direct/' + (fresh ? 'compose' : w.id) + '/draft')
  const [busy, wait] = useState(false)
  const [last, trace] = useState<Trace>()
  const [live, partial] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const sticky = useRef(true)
  const { agent, model, sandbox: box, sourceId, profileId } = execution(settings, choice)
  const binding = { bot: choice.bot, agent, model, sandbox: box, sourceId, profileId }
  const selectedSource = settings.sources.find(s => s.id === sourceId)
  const running = s?.status === 'running'
  const latest = runs.find(r => r.id === runId) ?? runs[0]
  const msgs = s?.messages.filter(m => m.role !== 'notice') || []
  const unavailable = !box && !!probes[agent] && !probes[agent]?.ok
  const errored = s?.status === 'error' || s?.status === 'cancelled'
  useEffect(() => {
    trace(undefined)
    partial('')
    if (!s?.runId) return
    const active = s.runId
    let dirty = false,
      alive = true
    void api<Run>({ cmd: 'runInfo', id: active }).then(r => {
      if (!dirty && alive) trace(r.events.at(-1))
    })
    const off = window.tandem.listen(n => {
      if (n.kind !== 'trace' || n.runId !== active) return
      dirty = true
      trace(n.event)
      if (n.event.kind === 'output' && n.event.detail) {
        const text = n.event.detail
        partial(v => (n.event.title === '正在回复' ? (v + text).slice(-8000) : text.slice(-8000)))
      }
    })
    return () => {
      alive = false
      off()
    }
  }, [s?.runId])
  useEffect(() => {
    if (list.current && sticky.current) list.current.scrollTop = list.current.scrollHeight
  }, [msgs.length, live, running])
  useEffect(() => {
    if (input.current) {
      input.current.style.height = 'auto'
      input.current.style.height = Math.min(200, input.current.scrollHeight) + 'px'
    }
  }, [prompt])
  async function pick() {
    const path = await api<string | null>({ cmd: 'pick', kind: 'folder' })
    if (path) {
      folder(path)
      allow(false)
    }
  }
  async function submit(text = prompt) {
    const message = text.trim()
    if (busy || running || !message) return
    const issue = problemWithChoice(settings, choice)
    if (issue) {
      setEdit(true)
      return toast(issue, true)
    }
    wait(true)
    sticky.current = true
    let thread = fresh ? '' : w.id
    try {
      if (fresh) {
        if (
          root &&
          write &&
          !(await confirm({
            title: '允许在此工程内写入？',
            body: '当前对话的执行器将可以编辑文件和运行项目命令。授权在重启后失效。\n\n' + root,
            ok: '允许写入',
          }))
        )
          return
        thread = await api<string>({
          cmd: 'newChat',
          data: { ...binding, root, write: !!root && write },
        })
        if (root && write) await api({ cmd: 'change', flow: thread, data: { type: 'write', allow: true } })
        await api({ cmd: 'run', flow: thread, id: 'dialog', text: message })
        set('')
        await sync(thread, true)
      } else if (s) {
        if (pendingBinding) {
          await api({
            cmd: 'change',
            flow: w.id,
            data: { type: 'assign', id: s.id, ...binding },
          })
          markBinding(false)
          await sync()
        }
        if (await exec(s.id, message)) {
          set('')
          setEdit(false)
        }
      }
    } catch (e) {
      if (fresh && thread) {
        localStorage.setItem('direct/' + thread + '/draft', message)
        set('')
        await sync(thread, true)
      }
      toast((e as Error).message, true)
    } finally {
      wait(false)
    }
  }
  async function saveName() {
    if (!title.trim()) return
    await api({ cmd: 'renameChat', flow: w.id, name: title.trim() })
    rename(false)
    await sync()
  }
  async function remove() {
    if (
      !(await confirm({
        title: '删除这段对话？',
        body: '本机将永久移除这段消息和动向，已产生的工程改动仍然保留。',
        ok: '删除对话',
        danger: true,
      }))
    )
      return
    await api({ cmd: 'delete', flow: w.id })
    set('')
    await sync(summaries[0]?.id || chats.find(c => c.id !== w.id)?.id, true)
    home()
  }
  const name = choice.bot?.name || names[agent]
  return (
    <main className="direct-shell">
      <div className="direct-main">
        <div className="chat-head">
          <MessagesSquare size={16} />
          {editing ? (
            <>
              <input
                autoFocus
                aria-label="对话标题"
                value={title}
                maxLength={90}
                onChange={e => setTitle(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) void saveName()
                  if (e.key === 'Escape') rename(false)
                }}
              />
              <IconButton title="保存对话标题" onClick={saveName}>
                <Check size={16} />
              </IconButton>
            </>
          ) : (
            <>
              <b className="ellipsis">{fresh ? '独立对话' : w.name}</b>
              {!fresh && (
                <IconButton
                  title="重命名对话"
                  onClick={() => {
                    setTitle(w.name)
                    rename(true)
                  }}
                >
                  <PencilLine size={14} />
                </IconButton>
              )}
            </>
          )}
          <span className="grow" />
          {!fresh && (
            <>
              <Button className="subtle small" onClick={() => events(!showEvents)}>
                <Pulse size={14} />
                动向
              </Button>
              <IconButton
                title="沿用配置新建对话"
                onClick={() => newChat({ ...binding, root, write: false })}
              >
                <MessageSquarePlus size={16} />
              </IconButton>
              <ArchiveAction item={w} disabled={busy || editing} />
              <IconButton title="删除对话" disabled={running || busy} onClick={remove}>
                <Trash2 size={15} />
              </IconButton>
            </>
          )}
        </div>
        <div
          className={cn('direct-scroll', fresh && 'fresh')}
          ref={list}
          onScroll={e => {
            const t = e.currentTarget
            sticky.current = t.scrollHeight - t.scrollTop - t.clientHeight < 90
          }}
        >
          <div className="direct-content">
            {fresh ? (
              <div className="chat-intro">
                <span className="glyph green">
                  <MessagesSquare size={24} />
                </span>
                <h1>和谁聊聊？</h1>
                <p>直接选择 Agent 或 Bot。此对话有独立的上下文，不会改变任何需求进度。</p>
              </div>
            ) : (
              msgs.map(m => {
                const r = runs.find(v => v.id === m.runId)
                return (
                  <article className={'direct-msg ' + m.role} key={m.id}>
                    <header>
                      {m.role === 'ai' && m.agent && <AgentIcon agent={m.agent} />}
                      <b>{m.role === 'ai' ? r?.bot?.name || (m.agent && names[m.agent]) : '我'}</b>
                      <small>
                        {m.role === 'ai' && r
                          ? [r.bot && names[r.agent], r.sourceName, r.model].filter(Boolean).join(' · ')
                          : ''}
                      </small>
                      <small>{time(m.at)}</small>
                      <CopyButton text={m.text} />
                    </header>
                    {m.role === 'ai' ? (
                      <Markdown text={m.text} />
                    ) : (
                      <div className="chat-question">{m.text}</div>
                    )}
                  </article>
                )
              })
            )}
            {running && (
              <div className="chat-live">
                <button onClick={() => events(true)}>
                  <LoaderCircle size={15} className="spin" />
                  <span className="ellipsis">{last?.title || '等待 ' + name + ' 回复'}</span>
                  <ArrowRight size={13} />
                </button>
                {live && <Markdown text={live} />}
              </div>
            )}
            {errored && (
              <div className="warning-block">
                <AlertTriangle size={15} />
                <div className="grow">
                  <b>这次对话没有完成</b>
                  <p>{s?.lastError?.slice(0, 900)}</p>
                  <div className="row">
                    <Button className="small" onClick={() => events(true)}>
                      查看动向
                    </Button>
                    <Button
                      className="small"
                      onClick={() => set(msgs.filter(m => m.role === 'human').at(-1)?.text || '')}
                    >
                      <RotateCcw size={13} />
                      填回上一条
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
        <div className={cn('direct-foot', fresh && 'fresh')}>
          {edit && (
            <div className="direct-options">
              <BindingFields
                inherit={false}
                value={choice}
                update={next => {
                  update(next)
                  markBinding(true)
                }}
                modelLabel="聊天模型"
                compact
              />
              {fresh && (
                <div className="row choose-root">
                  <Button className="small" onClick={pick}>
                    <FolderOpen size={14} />
                    {root ? '更换目录' : '选择工程（可选）'}
                  </Button>
                  {root ? (
                    <>
                      <span className="ellipsis grow" title={root}>
                        {root}
                      </span>
                      <IconButton
                        title="移除工程"
                        onClick={() => {
                          folder('')
                          allow(false)
                        }}
                      >
                        <X size={14} />
                      </IconButton>
                      <label className="check-item">
                        <input type="checkbox" checked={write} onChange={e => allow(e.target.checked)} />
                        可写
                      </label>
                    </>
                  ) : (
                    <small>留空即可直接聊天</small>
                  )}
                </div>
              )}
              {!fresh && (
                <p className="hint">
                  下一次发送时应用更改，当前对话历史也会传给所选执行器。需要干净上下文时请新建对话。
                </p>
              )}
            </div>
          )}
          <div className="direct-input">
            <textarea
              autoFocus
              ref={input}
              disabled={busy}
              rows={2}
              maxLength={150000}
              placeholder="输入消息，Enter 发送，Shift + Enter 换行"
              value={prompt}
              onChange={e => set(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void submit()
                }
              }}
            />
            <div className="row">
              <button
                className="agent-toggle"
                disabled={running || busy}
                onClick={() => setEdit(!edit)}
                title="更换 Bot、Agent 或模型"
              >
                <AgentIcon agent={agent} />
                <span className="ellipsis">
                  {name}
                  {choice.bot ? ' · ' + names[agent] : ''}
                  {model ? ' / ' + model : ''}
                  {sourceId && ' · ' + (selectedSource?.name ?? '来源不可用')}
                  {box && ' · 沙箱 ' + (settings.sandboxes.find(b => b.id === box)?.name ?? '不可用')}
                </span>
                <ChevronDown size={13} />
              </button>
              <span className="grow" />
              {root ? (
                <small className="row ellipsis" title={root}>
                  {write ? <FilePenLine size={13} /> : <Eye size={13} />}
                  {write ? '允许编辑' : cautious(agent) ? '只读指令' : '只读'} · {root.split(/[\\/]/).at(-1)}
                </small>
              ) : (
                <small>独立目录</small>
              )}
              {running ? (
                <IconButton
                  title="停止回复"
                  className="send"
                  onClick={() => api({ cmd: 'stop', flow: w.id, id: s?.id })}
                >
                  <Square size={15} />
                </IconButton>
              ) : (
                <IconButton
                  title="发送消息"
                  className="send"
                  disabled={!prompt.trim() || busy || unavailable}
                  onClick={() => submit()}
                >
                  <ArrowUp size={18} />
                </IconButton>
              )}
            </div>
          </div>
          {unavailable ? (
            <button className="text-action" onClick={() => open({ name: 'settings', tab: 'agents', agent })}>
              未检测到 {names[agent]}，下载与配置
            </button>
          ) : (
            <small>
              {cautious(agent)
                ? 'CLI 使用自身的权限配置，只连接可信的工程。'
                : '通过本机 CLI 调用所选模型，消息保存在本机。'}
            </small>
          )}
        </div>
      </div>
      {!fresh && showEvents && (
        <aside className="direct-events">
          <div className="chat-head">
            <b className="grow">对话动向</b>
            <IconButton title="关闭动向" onClick={() => events(false)}>
              <X size={16} />
            </IconButton>
          </div>
          <Activity runs={runs} active={latest} />
        </aside>
      )}
    </main>
  )
}
