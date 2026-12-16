import { SidebarUpdate } from './Updates'
import { visibleSteps, taskGraph } from '../shared/task-graph'
import { useState, useEffect } from 'react'
import { usePins } from './pins'
import { ArchiveAction } from './Archive'
import {
  CircleDot,
  GitPullRequest,
  PanelLeft,
  Pin,
  LayoutDashboard,
  ChevronDown,
  Plus,
  FolderOpen,
  Settings2,
  MessageSquarePlus,
  MessagesSquare,
  SquareStack,
  ChevronRight,
  ChevronDown as Expand,
  Archive,
  Files,
  History,
  Package,
  Workflow,
  Square,
  Minus,
  X,
  Search,
  Copy,
  Check,
  PanelLeftClose,
  CircleHelp,
  ClipboardList,
  Layers,
  MoreHorizontal,
  Home,
  ListTree,
} from 'lucide-react'
import mark from '../../resources/mark.svg'
import { api, cn, useStudio, IconButton } from './ui'
import type { Summary } from '../shared/types'
import { stagesOf, taskPhaseOf } from '../shared/workflow'
import type { Phase } from '../shared/types'
import type { Page } from './ui'

export function Titlebar({
  collapsed,
  toggle,
  onSearch,
}: {
  collapsed: boolean
  toggle: () => void
  onSearch: () => void
}) {
  const { flow: w, open, surface, home, archives } = useStudio()
  const [max, setMax] = useState(false)
  useEffect(() => {
    const update = () => void api<boolean>({ cmd: 'window', op: 'maximized' }).then(setMax)
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  return (
    <header className="titlebar">
      <div className="brand">
        <img src={mark} alt="" />
        <strong>Tandem</strong>
      </div>
      <IconButton title={collapsed ? '展开侧栏' : '折叠侧栏'} onClick={toggle}>
        {collapsed ? <PanelLeft /> : <PanelLeftClose />}
      </IconButton>
      <span className="vline" />
      <button className="crumb" onClick={home}>
        <Home size={15} />
        我的工作台
      </button>
      {surface !== 'home' && <ChevronRight size={13} />}
      {surface === 'flow' ? (
        <button
          className="project-select"
          onClick={() => open({ name: 'projects' })}
          title={w.root || w.name}
        >
          <FolderOpen size={16} />
          <span className="ellipsis">{w.name}</span>
          <ChevronDown size={14} />
        </button>
      ) : (
        surface !== 'home' && (
          <span className="crumb-label ellipsis">
            {surface === 'chat'
              ? w.name
              : surface === 'archive'
                ? '归档'
                : surface === 'issues'
                  ? '开发者'
                  : '新对话'}
          </span>
        )
      )}
      <div className="grow" />
      <button
        className="search-btn"
        title={
          surface === 'issues'
            ? '搜索 Issue'
            : surface === 'archive' && archives.length
              ? '搜索归档'
              : '搜索工作台'
        }
        onClick={onSearch}
      >
        <Search size={15} />
        搜索<kbd>Ctrl K</kbd>
      </button>
      <IconButton title="使用指南" onClick={() => open({ name: 'help' })}>
        <CircleHelp />
      </IconButton>
      <span className="vline" />
      <div className="window-buttons">
        <IconButton title="最小化" onClick={() => api({ cmd: 'window', op: 'minimize' })}>
          <Minus />
        </IconButton>
        <IconButton title={max ? '还原' : '最大化'} onClick={() => api({ cmd: 'window', op: 'maximize' })}>
          {max ? <Copy /> : <Square />}
        </IconButton>
        <IconButton title="关闭窗口" onClick={() => api({ cmd: 'window', op: 'close' })}>
          <X />
        </IconButton>
      </div>
    </header>
  )
}

export function Sidebar({ collapsed }: { collapsed: boolean }) {
  const {
    surface,
    home,
    newChat,
    flow: w,
    open,
    summaries,
    chats,
    archives,
    showArchive,
    showIssues,
    sync,
  } = useStudio()
  const [query, setQuery] = useState('')
  const [showChat, setChat] = useState(true)
  const [showNeeds, setNeeds] = useState(true)
  const filtered = (s: Summary) =>
    !query || [s.name, s.root, s.current].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  const pins = usePins()
  const projects = [...summaries].sort((a, b) => Number(pins.includes(b.id)) - Number(pins.includes(a.id)))
  const current = surface === 'chat' || surface === 'flow' ? w.id : ''
  useEffect(() => {
    if (!current || collapsed) return
    if (surface === 'chat') setChat(true)
    else setNeeds(true)
    const frame = requestAnimationFrame(() =>
      document.querySelector('.rail .nav-project.active')?.scrollIntoView({ block: 'nearest' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [current, collapsed, surface])
  function item(s: Summary) {
    return (
      <div className="rail-entry" key={s.id}>
        <button
          className={cn('nav-project', s.id === current && 'active')}
          data-project={s.id}
          onClick={() => sync(s.id, true)}
          title={[s.name, s.current, s.chat ? '' : s.root].filter(Boolean).join(' · ')}
        >
          {s.chat ? (
            <MessagesSquare size={14} />
          ) : (
            <i className={cn('signal', s.state, s.running && 'live')} />
          )}
          <span className="ellipsis">{s.name}</span>
          {pins.includes(s.id) && <Pin size={12} />}
          {s.running > 0 ? (
            <em className="running-count">{s.running}</em>
          ) : (
            !s.chat && (
              <small>
                {s.done}/{s.total}
              </small>
            )
          )}
        </button>
        <ArchiveAction item={s} />
      </div>
    )
  }
  const head = (name: string, count: number, expanded: boolean, toggle: () => void, add?: () => void) => (
    <div className="rail-head">
      <button aria-expanded={expanded} onClick={toggle}>
        {expanded ? <Expand size={13} /> : <ChevronRight size={13} />}
        {name}
        <small>{count}</small>
      </button>
      {add && (
        <IconButton title={name === '对话' ? '发起新对话' : '添加需求'} onClick={add}>
          <Plus size={15} />
        </IconButton>
      )}
    </div>
  )
  return (
    <aside className="sidebar rail">
      <nav>
        <button title="工作台" className={cn('nav-row', surface === 'home' && 'selected')} onClick={home}>
          <LayoutDashboard size={17} />
          <span>工作台</span>
        </button>
        <button title="新建需求 (Ctrl N)" className="nav-row new-flow" onClick={() => open({ name: 'new' })}>
          <Plus size={18} />
          <span>新建需求</span>
        </button>
        <button
          title="新对话"
          className={cn('nav-row', surface === 'compose' && 'selected')}
          onClick={() => newChat()}
        >
          <MessageSquarePlus size={17} />
          <span>新对话</span>
        </button>
      </nav>
      {collapsed ? (
        <div className="rail-compact">
          <IconButton title="所有需求" onClick={() => open({ name: 'projects' })}>
            <ClipboardList size={18} />
          </IconButton>
          <IconButton title="搜索对话和需求" onClick={() => open({ name: 'search' })}>
            <Search size={18} />
          </IconButton>
        </div>
      ) : (
        <>
          <div className="rail-filter">
            <Search size={14} />
            <input
              placeholder="筛选需求和对话"
              aria-label="筛选需求和对话"
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
            {query && (
              <IconButton title="清除筛选" onClick={() => setQuery('')}>
                <X size={13} />
              </IconButton>
            )}
          </div>
          <div className="rail-scroll">
            {head(
              '我的需求',
              projects.length,
              showNeeds,
              () => setNeeds(!showNeeds),
              () => open({ name: 'new' }),
            )}
            {(showNeeds || query) && projects.filter(filtered).map(item)}
            {showNeeds &&
              !projects.length &&
              !query &&
              (archives.some(item => !item.chat) ? (
                <p className="rail-empty">暂无活跃需求</p>
              ) : (
                <button className="rail-empty" onClick={() => open({ name: 'new' })}>
                  创建第一条需求
                </button>
              ))}
            {(!!chats.length || surface === 'compose') &&
              head(
                '对话',
                chats.length,
                showChat,
                () => setChat(!showChat),
                () => newChat(),
              )}
            {(showChat || query) && chats.filter(filtered).map(item)}
            {query && ![...summaries, ...chats].some(filtered) && (
              <p className="rail-empty">没有匹配的内容</p>
            )}
          </div>
        </>
      )}
      <nav className="sidebar-bottom">
        <SidebarUpdate />
        <button
          className={cn('nav-row', surface === 'issues' && 'selected')}
          aria-current={surface === 'issues' ? 'page' : undefined}
          title="Issue 工作台"
          aria-label="Issue 工作台"
          onClick={() => showIssues()}
        >
          <GitPullRequest size={17} />
          <span>Issue 工作台</span>
        </button>
        <button
          className={cn('nav-row', surface === 'archive' && 'selected')}
          title="归档"
          aria-label="归档"
          aria-current={surface === 'archive' ? 'page' : undefined}
          onClick={showArchive}
        >
          <Archive size={17} />
          <span>归档</span>
          {!!archives.length && !collapsed && <em>{archives.length}</em>}
        </button>
        <button
          className="nav-row"
          title="工作台设置"
          onClick={() => open({ name: 'settings', tab: 'desktop' })}
        >
          <Settings2 size={17} />
          <span>设置</span>
        </button>
      </nav>
    </aside>
  )
}

export function ProjectNav() {
  const { flow: w, page, changePage, runs, open, showIssues } = useStudio()
  const buttons: [Page, string, typeof Files, number?][] = [
    ['canvas', '工作流', Workflow],
    ['delivery', '交付总览', SquareStack],
    ['documents', '需求资料', Files, w.materials.length],
    ['outputs', '产出物', Package, w.steps.filter(n => n.revisions.length).length],
    ['runs', '运行记录', History, runs.length],
  ]
  return (
    <nav className="project-tabs" aria-label="需求详情">
      {buttons.map(([key, title, Icon, badge]) => (
        <button
          key={key}
          className={cn('nav-row', (page === key || (key === 'canvas' && page === 'list')) && 'selected')}
          title={title}
          onClick={() => changePage(key)}
        >
          <Icon size={15} />
          <span>{title}</span>
          {!!badge && <em>{badge}</em>}
        </button>
      ))}
      <span className="grow" />
      {w.issue && (
        <button
          className="nav-row issue-jump"
          onClick={() => showIssues(w.issue)}
          title="返回 Issue 工作台，查看认领和 PR"
        >
          <CircleDot size={14} />
          Issue #{w.issue}
        </button>
      )}
      {!w.demo && (
        <IconButton title="打开工程目录" onClick={() => api({ cmd: 'open', what: 'project', flow: w.id })}>
          <FolderOpen size={16} />
        </IconButton>
      )}
      <ArchiveAction item={w} />
      <IconButton title="流程设置" onClick={() => open({ name: 'project' })}>
        <MoreHorizontal size={18} />
      </IconButton>
    </nav>
  )
}

export function StagesNav() {
  const { flow: w, phase, changePhase, open } = useStudio()
  const visible = visibleSteps(w)
  const supporting = new Set(taskGraph(w).support.map(t => t.ticket.id))
  const done = visible.filter(n => n.status === 'done').length
  useEffect(() => {
    document.querySelector('.stage-strip .chosen')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [phase, w.id])
  return (
    <div className="stage-line">
      <div
        className="stage-strip"
        onWheel={e => {
          if (e.deltaY && !e.deltaX) e.currentTarget.scrollLeft += e.deltaY
        }}
      >
        <button
          className={cn('stage', phase === 'all' && 'chosen')}
          title="全部节点"
          onClick={() => changePhase('all')}
        >
          <Layers size={14} />
          <span>全流程</span>
          <small>
            {done}/{visible.length}
          </small>
        </button>
        {stagesOf(w).map((label, i) => {
          const group = visible.filter(n => n.phase === i)
          const cards = group.filter(n => !n.ticket || !supporting.has(n.ticket))
          const fin = cards.filter(s => s.status === 'done').length
          const finished = !!group.length && group.every(s => s.status === 'done')
          return (
            <button
              className={cn('stage', phase === i && 'chosen')}
              key={i}
              title={label}
              onClick={() => changePhase(i as Phase)}
            >
              <b className={cn('stage-num', finished && 'checked')}>
                {finished ? <Check size={11} /> : i + 1}
              </b>
              <span className="ellipsis">{label}</span>
              {group.some(n => n.status === 'running') ? (
                <i className="blink" />
              ) : (
                <small>
                  {group.length
                    ? fin === cards.length && !finished
                      ? '待验证'
                      : fin + '/' + cards.length
                    : i === taskPhaseOf(w) && w.steps.some(s => s.kind === 'plan') && !w.tickets.length
                      ? '待拆分'
                      : '0/0'}
                </small>
              )}
            </button>
          )
        })}
      </div>
      <IconButton title="编排阶段" onClick={() => open({ name: 'stages' })}>
        <ListTree size={16} />
      </IconButton>
    </div>
  )
}
