import { resolvedBot } from '../shared/bots'
import { execution } from '../shared/execution'
import { useState } from 'react'
import { Usage } from './Usage'
import { usePins, pin } from './pins'
import { ArchiveAction } from './Archive'
import {
  ArrowUpRight,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  Clock3,
  Inbox,
  ListFilter,
  MessageSquarePlus,
  Pin,
  PinOff,
  Play,
  Plus,
  Search,
  Sparkles,
  SlidersHorizontal,
  ArrowRight,
  Workflow,
  FileStack,
} from 'lucide-react'
import type { Summary } from '../shared/types'
import { agents, names } from '../shared/types'
import { Button, IconButton, cn, useStudio, when, AgentIcon } from './ui'

const statuses = {
  running: '运行中',
  attention: '待处理',
  ready: '待推进',
  failed: '需检查',
  done: '已完成',
}
const filters = ['all', 'attention', 'running', 'ready', 'done'] as const
function timeAgo(now: number) {
  const secs = Math.max(0, (Date.now() - now) / 1000)
  if (secs < 60) return '刚刚'
  if (secs < 3600) return Math.floor(secs / 60) + ' 分钟前'
  if (secs < 86400) return Math.floor(secs / 3600) + ' 小时前'
  const t = new Date(now)
  return t.getMonth() + 1 + ' 月 ' + t.getDate() + ' 日'
}
const priority = { failed: 0, attention: 1, running: 2, ready: 3, done: 4 }
function matches(s: Summary, f: (typeof filters)[number]) {
  return (
    f === 'all' ||
    (f === 'attention' && s.state === 'failed') ||
    (f === 'running' && s.running > 0) ||
    f === s.state
  )
}

export function Workbench() {
  const { summaries, chats, archives, showArchive, sync, open, newChat, settings, probes } = useStudio()
  const archivedJobs = archives.filter(item => !item.chat).length
  const [query, search] = useState('')
  const [filter, show] = useState<(typeof filters)[number]>('all')
  const pins = usePins()
  const [recent, sort] = useState(false)
  const jobs = summaries
  const available = agents.filter(a => probes[a]?.ok)
  const list = jobs
    .filter(
      s =>
        matches(s, filter) &&
        [s.name, s.stage, s.root, s.current, s.owner]
          .join(' ')
          .toLowerCase()
          .includes(query.toLowerCase().trim()),
    )
    .sort(
      (a, b) =>
        Number(pins.includes(b.id)) - Number(pins.includes(a.id)) ||
        (!recent ? priority[a.state ?? 'ready'] - priority[b.state ?? 'ready'] : 0) ||
        b.updated - a.updated,
    )
  const pending = jobs.filter(s => matches(s, 'attention')).length
  const active = jobs.filter(s => s.running > 0).length
  return (
    <main className="workbench">
      <div className="desk">
        <header className="desk-header">
          <div className="grow">
            <h1>我的工作台</h1>
            <p>
              {jobs.length ? (
                <>
                  {jobs.length} 条需求
                  <span /> {active} 条运行中
                  <span /> {pending ? pending + ' 条等你处理' : '暂无待办'}
                </>
              ) : archivedJobs ? (
                '暂无活跃需求，可以新建需求或从归档恢复。'
              ) : (
                '从第一条需求开始，或直接和 Agent 聊聊。'
              )}
            </p>
          </div>
          <Button onClick={() => newChat()}>
            <MessageSquarePlus size={16} />
            新对话
          </Button>
          <Button className="primary" onClick={() => open({ name: 'new' })}>
            <Plus size={16} />
            新建需求
          </Button>
        </header>
        <Usage />
        <section className="demand-section">
          <div className="desk-filters">
            <div className="desk-tabs">
              {filters.map(f => (
                <button key={f} className={cn(f === filter && 'active')} onClick={() => show(f)}>
                  {f === 'all' ? '全部需求' : statuses[f]}
                  <small>{jobs.filter(j => matches(j, f)).length}</small>
                </button>
              ))}
            </div>
            <div className="grow" />
            <div className="desk-search">
              <Search size={14} />
              <input
                type="search"
                placeholder="查找需求"
                aria-label="查找需求"
                value={query}
                onChange={e => search(e.target.value)}
              />
            </div>
            <IconButton
              title={recent ? '改为待办优先' : '改为最近更新优先'}
              className={cn(recent && 'selected')}
              onClick={() => sort(!recent)}
            >
              {recent ? <Clock3 size={16} /> : <ListFilter size={16} />}
            </IconButton>
          </div>
          {list.length > 0 ? (
            <div className="demand-list">
              <div className="demand-grid labels">
                <span>需求名称</span>
                <span>状态</span>
                <span>当前阶段与节点</span>
                <span>节点进度</span>
                <span>最近更新</span>
              </div>
              {list.map(j => {
                const status = j.state ?? 'ready'
                const percent = j.total ? Math.floor((100 * j.done) / j.total) : 0
                const StateIcon =
                  status === 'running'
                    ? Play
                    : status === 'done'
                      ? CheckCheck
                      : status === 'failed'
                        ? CircleAlert
                        : status === 'attention'
                          ? Inbox
                          : Clock3
                return (
                  <div key={j.id} className="demand-line">
                    <button
                      className="demand-grid"
                      data-job={j.id}
                      onClick={() => sync(j.id, true)}
                      title={'打开 ' + j.name}
                    >
                      <span className="cell-title">
                        <span className={cn('project-stamp', status)}>
                          <FileStack size={17} />
                        </span>
                        <span className="cell-lines">
                          <strong className="ellipsis">{j.name}</strong>
                          <small title={j.root} className="ellipsis">
                            {j.root.split(/[\\/]/).at(-1) || j.root}
                          </small>
                        </span>
                      </span>
                      <span className={cn('job-status', status)}>
                        <StateIcon size={13} />
                        {j.attentionLabel || statuses[status]}
                      </span>
                      <span className="cell-lines">
                        <b className="ellipsis">{j.stage || '尚未编排'}</b>
                        <small className="ellipsis">
                          {status === 'done' ? '全部节点已完成' : j.current || '添加首个节点'}
                          {j.running > 1 ? ' · ' + j.running + ' 个并行' : ''}
                        </small>
                      </span>
                      <span className="job-bar">
                        <small>
                          {j.done} / {j.total}
                        </small>
                        <span className="bar">
                          <i style={{ width: percent + '%' }} />
                        </span>
                      </span>
                      <small title={when(j.updated)}>{timeAgo(j.updated)}</small>
                      <ChevronRight size={15} />
                    </button>
                    <ArchiveAction item={j} />
                    <IconButton
                      className={cn('pin-job', pins.includes(j.id) && 'active')}
                      title={pins.includes(j.id) ? '取消置顶' : '置顶需求'}
                      onClick={() => pin(j.id)}
                    >
                      {pins.includes(j.id) ? <PinOff size={13} /> : <Pin size={13} />}
                    </IconButton>
                  </div>
                )
              })}
            </div>
          ) : !jobs.length && archivedJobs ? (
            <div className="first-job">
              <h2>需求已全部归档</h2>
              <p>归档中有 {archivedJobs} 条需求，可以随时查看资料、对话和产出。</p>
              <Button onClick={showArchive}>
                查看归档 <ArrowRight size={14} />
              </Button>
            </div>
          ) : !jobs.length ? (
            <div className="first-job">
              <div className="steps-ornament">
                <span>
                  <FileStack size={19} />
                </span>
                <i />
                <span>
                  <Workflow size={20} />
                </span>
                <i />
                <span>
                  <CheckCheck size={20} />
                </span>
              </div>
              <h2>从需求到交付</h2>
              <p>选一个工程，导入项目资料。先双向问答，再签署 Spec、拆分任务和验收。</p>
              <div className="row">
                <Button className="primary" onClick={() => open({ name: 'new' })}>
                  创建第一条需求 <ArrowRight size={14} />
                </Button>
              </div>
            </div>
          ) : (
            <div className="no-hits">
              <Inbox size={24} />
              当前筛选下没有需求
              <Button
                onClick={() => {
                  show('all')
                  search('')
                }}
              >
                查看全部
              </Button>
            </div>
          )}
        </section>
        <div className="desk-footer">
          <section className="quick-chat">
            <div className="row">
              <h3 className="grow">快速对话</h3>
              <IconButton title="管理执行器" onClick={() => open({ name: 'settings', tab: 'agents' })}>
                <SlidersHorizontal size={15} />
              </IconButton>
            </div>
            <div className="quick-bots">
              {settings.bots
                .slice(0, 3)
                .map(b => resolvedBot(settings, b))
                .map(b => (
                  <button key={b.id} onClick={() => newChat({ ...execution(settings, b), root: '', bot: b })}>
                    <Sparkles size={15} />
                    <span className="ellipsis">{b.name}</span>
                    <ArrowUpRight size={13} />
                  </button>
                ))}
              {available.map(a => (
                <button
                  key={a}
                  onClick={() => newChat({ agent: a, root: '' })}
                  title={'使用 ' + names[a] + ' 开始对话'}
                >
                  <AgentIcon agent={a} />
                  {names[a]}
                  <ArrowUpRight size={13} />
                </button>
              ))}
              {!available.length && (
                <button onClick={() => open({ name: 'settings', tab: 'agents' })}>
                  <Plus size={14} />
                  安装或连接 Agent
                </button>
              )}
            </div>
          </section>
          <section className="recents">
            <div className="row">
              <h3 className="grow">最近对话</h3>
              <IconButton title="查找对话" onClick={() => open({ name: 'search' })}>
                <Search size={15} />
              </IconButton>
            </div>
            {chats.length ? (
              chats.slice(0, 4).map(c => (
                <div className="recent-row" key={c.id}>
                  <button onClick={() => sync(c.id, true)}>
                    <span className="grow ellipsis">{c.name}</span>
                    <small>{timeAgo(c.updated)}</small>
                  </button>
                  <ArchiveAction item={c} />
                </div>
              ))
            ) : (
              <p>这里会保留独立对话，与你的需求上下文分开。</p>
            )}
          </section>
        </div>
      </div>
    </main>
  )
}
