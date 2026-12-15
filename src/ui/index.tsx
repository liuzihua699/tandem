import { Component, useState, useEffect, useCallback, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { AlertTriangle, CheckCircle2, RefreshCcw } from 'lucide-react'
import type { Snapshot, Workflow, Action, ChatInput } from '../shared/types'
import { isWrite, node, blockers, stagesOf, createFlow } from '../shared/workflow'
import { blank } from '../shared/templates'
import { IssueWorkbench } from './Issues'
import { ArchiveView } from './Archive'
import { Studio, api, Button, cn, Modal, nextStep } from './ui'
import type { Tab, Page, PhaseFilter, Overlay, Confirmation, State } from './ui'
import { Titlebar, Sidebar, ProjectNav, StagesNav } from './Shell'
import { Workbench } from './Workbench'
import { DirectChat } from './DirectChat'
import { Canvas } from './Canvas'
import { Inspector } from './Inspector'
import { PageContent } from './Pages'
import { Overlays } from './Overlays'
import '@xyflow/react/dist/style.css'
import './base.css'
import './canvas.css'
import './panel.css'
import './dialogs.css'
import './design.css'
import './workspace.css'
import './bots.css'
import './intake.css'
import './pickers.css'
import './archive.css'
import './usage.css'
import './mcp.css'
import './tasks.css'
import './resolution.css'
import './issues.css'
import { taskGraph } from '../shared/task-graph'

// Shared UI context for an empty workspace. The main process never stores or runs this view.
const emptyView = { ...createFlow({ name: '', root: '', goal: '' }, blank()), id: '' }
type NoticeBar = { text: string; error: boolean; undo?: () => Promise<void> }
function App() {
  const [snap, setSnap] = useState<Snapshot>()
  const [surface, setSurface] = useState<State['surface']>('home')
  const [issueFocus, setIssueFocus] = useState<number>()
  const [pendingChat, prepare] = useState<ChatInput>()
  const [composeKey, bump] = useState(0)
  const [phaseState, setPhase] = useState<PhaseFilter>(0)
  const [page, setPage] = useState<Page>('canvas')
  const [selectedId, setId] = useState('')
  const [runId, setRun] = useState<string>()
  const [tab, setTab] = useState<Tab>('chat')
  const [panel, setPanel] = useState(true)
  const [wide, setWide] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [overlay, open] = useState<Overlay | null>(null)
  const [setup, showSetup] = useState<Extract<Overlay, { name: 'settings' }> | null>(null)
  const [flash, setFlash] = useState<NoticeBar>()
  const [confirmation, setConfirm] = useState<Confirmation & { finish: (ok: boolean) => void }>()
  const archiveSearch = useRef<HTMLInputElement>(null)
  const search = useCallback(() => {
    if (archiveSearch.current) {
      archiveSearch.current.focus()
      archiveSearch.current.select()
    } else open({ name: 'search' })
  }, [])
  const toastTimer = useRef<number>(0)
  const current = useRef<string>('')
  const picking = useRef(false)
  const seq = useRef(0)
  const notify = useCallback((text: string, error = false, undo?: NoticeBar['undo']) => {
    setFlash({ text, error, undo })
    clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setFlash(undefined), error || undo ? 6600 : 2900)
  }, [])
  const confirm = useCallback(
    (c: Confirmation) =>
      new Promise<boolean>(resolve =>
        setConfirm({
          ...c,
          finish: (ok: boolean) => {
            setConfirm(undefined)
            resolve(ok)
          },
        }),
      ),
    [],
  )
  const sync = useCallback(async (id?: string, pick = false) => {
    const num = ++seq.current
    if (pick) {
      current.current = id || ''
      picking.current = true
    }
    const data = await api<Snapshot>({
      cmd: 'boot',
      flow: id || current.current || undefined,
      background: !pick && !!current.current,
    })
    if (seq.current !== num) return
    if (picking.current) {
      setSurface(!data.flow ? 'home' : data.flow.chat ? 'chat' : 'flow')
      showSetup(null)
      open(null)
    } else if (!data.flow) {
      setSurface(s => (s === 'flow' || s === 'chat' ? 'home' : s))
    }
    if (data.flow && (picking.current || current.current !== data.flow.id)) {
      const next = nextStep(data.flow)
      setPhase(next.phase)
      setId(next.id)
      setPanel(!!next.id)
      setTab(next.merge ? 'output' : next.ticket ? 'task' : startTab(next.kind, next.status))
      setRun(undefined)
      setPage('canvas')
      setWide(false)
    }
    picking.current = false
    current.current = data.flow?.id ?? ''
    setSnap(data)
  }, [])
  useEffect(() => {
    const onErr = (ev: PromiseRejectionEvent) => {
      notify(ev.reason?.message || String(ev.reason), true)
      ev.preventDefault()
    }
    window.addEventListener('unhandledrejection', onErr)
    void sync()
    let ref = 0
    const off = window.tandem.listen(n => {
      if (n.kind !== 'refresh') return
      clearTimeout(ref)
      ref = window.setTimeout(() => void sync(), 55)
    })
    return () => {
      window.removeEventListener('unhandledrejection', onErr)
      clearTimeout(ref)
      off()
    }
  }, [sync, notify])
  useEffect(() => {
    const theme = snap?.settings.theme || 'light'
    const media = matchMedia('(prefers-color-scheme: dark)')
    const update = () =>
      (document.documentElement.dataset.theme =
        theme === 'system' ? (media.matches ? 'dark' : 'light') : theme)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [snap?.settings.theme])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (overlay || confirmation) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        search()
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        open({ name: 'new' })
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        setCollapsed(v => !v)
      }
      if (e.key === 'Escape') {
        if (wide) setWide(false)
        else setPanel(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [overlay, confirmation, wide, search])
  if (!snap)
    return (
      <div className="loading">
        {flash ? (
          <>
            <AlertTriangle />
            {flash.text}
            <Button onClick={() => location.reload()}>重新载入</Button>
          </>
        ) : (
          <RefreshCcw className="spin" />
        )}
      </div>
    )
  const flow = snap.flow ?? emptyView
  const phase = phaseState === 'all' || stagesOf(flow)[phaseState] ? phaseState : 0
  const selected = flow.steps.find(s => s.id === selectedId) ?? nextStep(flow)
  const select = (id: string, t?: Tab, r?: string) => {
    const s = node(flow, id)
    setId(id)
    setTab(t || (s.ticket ? 'task' : startTab(s.kind, s.status)))
    setPanel(true)
    setRun(r)
  }
  const focus = (id: string) => {
    const s = node(flow, id)
    if (phase !== 'all') setPhase(s.phase)
    setPage('canvas')
    select(id, s.merge ? 'output' : undefined)
  }
  const changePage = (v: Page) => {
    setPage(v)
    setPanel(v === 'canvas')
    setWide(false)
  }
  const changePhase = (next: PhaseFilter) => {
    setPhase(next)
    if (page !== 'list') setPage('canvas')
    if (next === 'all') {
      setPanel(false)
      setWide(false)
      return
    }
    const subset = flow.steps.filter(s => s.phase === next)
    const cards = taskGraph(flow)
      .tasks.map(t => t.current)
      .filter(n => n.phase === next)
    const pool = cards.length ? cards : subset
    const s =
      pool.find(s => s.status === 'running') ??
      pool.find(s => s.status !== 'done' && !blockers(flow, s).length) ??
      pool.find(s => s.status !== 'done') ??
      pool[0]
    setWide(false)
    if (s) select(s.id)
    else setPanel(false)
  }
  async function act(data: Action) {
    const w = await api<Workflow>({ cmd: 'change', flow: flow.id, data })
    if (w.id === current.current) setSnap(s => (s ? { ...s, flow: w } : s))
    return w
  }
  async function exec(id: string, text: string, consultRevision?: string) {
    const s = node(flow, id)
    if (!flow.demo && isWrite(s) && !flow.writeAllowed) {
      if (
        !(await confirm({
          title: '允许在这个工程中开发？',
          body:
            '可写节点可以更改以下目录中的文件，调用本地 CLI 并执行项目命令。只对你信任的仓库开启。授权在本次应用退出后失效。\n\n' +
            flow.root,
          ok: '允许写入',
        }))
      )
        return ''
      await act({ type: 'write', allow: true })
    }
    const run = await api<string>({ cmd: 'run', flow: flow.id, id, text, consultRevision })
    setRun(undefined)
    setTab('chat')
    await sync()
    return run
  }
  function advance(w: Workflow, from: string, to?: string) {
    const next = to
      ? node(w, to)
      : (w.steps.find(n => n.deps.includes(from) && n.status !== 'done' && !blockers(w, n).length) ??
        nextStep(w))
    setPage('canvas')
    setPhase(next.phase)
    setId(next.id)
    setPanel(!!next.id)
    setWide(false)
    setTab(next.merge ? 'output' : next.ticket ? 'task' : startTab(next.kind, next.status))
    setRun(undefined)
  }
  async function exportDoc(id?: string, history = false) {
    const saved = await api<string | null>({ cmd: 'export', flow: flow.id, id, history })
    if (saved) notify('已导出到 ' + saved)
  }
  async function restore(id: string, navigate = true) {
    await api({ cmd: 'restore', flow: id })
    if (navigate) await sync(id, true)
    else await sync()
    notify('已恢复到工作台')
  }
  const value: State = {
    ...snap,
    flow,
    surface,
    showIssues: number => {
      showSetup(null)
      open(null)
      setWide(false)
      setIssueFocus(number)
      setSurface('issues')
    },
    showArchive: () => {
      showSetup(null)
      open(null)
      setWide(false)
      setSurface('archive')
    },
    archive: async id => {
      const item = [...snap.summaries, ...snap.chats].find(i => i.id === id)
      if (!item) return
      await api({ cmd: 'archive', flow: id })
      await sync()
      notify('已归档「' + item.name + '」', false, () => restore(id, false))
    },
    restore,
    home: () => {
      showSetup(null)
      open(null)
      setWide(false)
      setSurface('home')
    },
    newChat: v => {
      showSetup(null)
      open(null)
      setWide(false)
      prepare(v)
      bump(k => k + 1)
      setSurface('compose')
    },
    phase,
    page,
    selected,
    tab,
    panel,
    wide,
    select,
    focus,
    open: next => {
      // Keep an in-progress requirement, node or plan mounted during setup.
      if (
        next?.name === 'settings' &&
        overlay &&
        ['assign', 'add', 'edit', 'plan', 'new', 'project', 'designer'].includes(overlay.name)
      ) {
        showSetup(next)
        return
      }
      if (setup) showSetup(null)
      if (next || !setup) open(next)
    },
    runId,
    setPanel,
    setWide,
    sync,
    confirm,
    act,
    changePhase,
    changePage,
    changeTab: setTab,
    exec,
    toast: notify,
    advance,
    exportDoc,
  }
  const showPanel =
    surface === 'flow' &&
    !!flow.steps.length &&
    panel &&
    (page === 'canvas' || page === 'list' || page === 'delivery' || page === 'runs' || page === 'outputs')
  return (
    <Studio.Provider value={value}>
      <div
        className={cn(
          'app',
          collapsed && 'collapsed',
          showPanel && 'panel-open',
          wide && showPanel && 'wide',
        )}
      >
        <Titlebar onSearch={search} collapsed={collapsed} toggle={() => setCollapsed(!collapsed)} />
        <div className="body">
          <Sidebar collapsed={collapsed} />
          {surface === 'home' ? (
            <Workbench />
          ) : surface === 'issues' ? (
            <IssueWorkbench focus={issueFocus} searchRef={archiveSearch} />
          ) : surface === 'archive' ? (
            <ArchiveView searchRef={archiveSearch} />
          ) : surface === 'compose' || surface === 'chat' ? (
            <DirectChat
              key={surface === 'compose' ? 'new-' + composeKey : flow.id}
              initial={pendingChat}
              fresh={surface === 'compose'}
            />
          ) : (
            <div className="project-area">
              <ProjectNav />
              <div className="project-body">
                <main key={flow.id} className="workarea">
                  {(page === 'canvas' || page === 'list') && <StagesNav />}
                  {page === 'canvas' ? <Canvas key={flow.id} /> : <PageContent key={page} />}
                </main>
                {showPanel && <Inspector key={flow.id + '-' + (selected.instanceId || selected.id)} />}
              </div>
            </div>
          )}
        </div>
        {overlay && <Overlays key={overlay.name} mode={overlay} />}
        {setup && <Overlays key="nested-settings" mode={setup} />}
        {confirmation && (
          <Modal
            title={confirmation.title}
            size="small-dialog"
            icon={confirmation.danger ? AlertTriangle : CheckCircle2}
            onClose={() => confirmation.finish(false)}
            footer={
              <>
                <Button onClick={() => confirmation.finish(false)}>取消</Button>
                <Button
                  className={confirmation.danger ? 'danger' : 'primary'}
                  onClick={() => confirmation.finish(true)}
                >
                  {confirmation.ok || '确认'}
                </Button>
              </>
            }
          >
            <div className="confirm-text">{confirmation.body}</div>
          </Modal>
        )}
        {flash && <Flash {...flash} close={() => setFlash(undefined)} />}
      </div>
    </Studio.Provider>
  )
}
function startTab(kind: string, status: string): Tab {
  return ['manual', 'meeting', 'sign', 'accept'].includes(kind) ||
    (['plan', 'spec', 'document'].includes(kind) && ['waiting', 'done'].includes(status))
    ? 'output'
    : 'chat'
}
function Flash({ text, error, undo, close }: NoticeBar & { close: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.showPopover()
  }, [text])
  return (
    <div ref={ref} popover="manual" role="status" className={cn('toast', error && 'err')} onClick={close}>
      {error ? <AlertTriangle size={17} /> : <CheckCircle2 size={17} />}
      <span className={undo ? 'ellipsis' : undefined}>{text}</span>
      {undo && (
        <button className="undo-archive" onClick={() => void undo()}>
          撤销
        </button>
      )}
    </div>
  )
}
class Boundary extends Component<{ children: React.ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    return this.state.error ? (
      <div className="loading">
        <AlertTriangle />
        <strong>工作台遇到异常</strong>
        <p>{this.state.error.message}</p>
        <Button onClick={() => location.reload()}>重新载入</Button>
      </div>
    ) : (
      this.props.children
    )
  }
}
createRoot(document.getElementById('root')!).render(
  <Boundary>
    <App />
  </Boundary>,
)
