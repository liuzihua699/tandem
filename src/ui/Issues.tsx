import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import {
  ArrowUpRight,
  BookOpen,
  Check,
  CircleCheck,
  CircleDot,
  GitBranch,
  GitPullRequest,
  Inbox,
  LoaderCircle,
  MessageSquarePlus,
  MessagesSquare,
  RefreshCw,
  Search,
  UserRoundCheck,
  X,
} from 'lucide-react'
import { repository, type DeskView, type IssueLink } from '../shared/issues'
import { cn, Button, IconButton, when } from './ui'
import { DeskContext, issue, issueError, Alert } from './IssueUI'
import { Discussion } from './IssueDiscussion'
import { IssueDetail } from './IssueDetail'

const last = 'tandem.issues.last'
type Entry = {
  key: string
  title: string
  label: string
  date: number
  closed: boolean
  thread?: boolean
  owner?: string
}
function status(link?: IssueLink) {
  if (link?.pull)
    return { merged: '已合并', draft: 'PR 草稿', open: 'PR 审查中', closed: 'PR 已关闭' }[link.pull.state]
  if (link?.submission) return '待核对 PR'
  if (link?.flow) return '已转需求'
  if (link) return '待生成需求'
}
function records(data: DeskView): Entry[] {
  const drafts: Entry[] = data.discussions
    .filter(d => !d.published)
    .map(d => ({
      key: d.id,
      title: d.proposal?.title || d.messages[0]?.text || '新讨论',
      label: data.pending[d.id] || (d.pending ? '待核对提交' : d.proposal ? '待发布' : '讨论中'),
      date: d.updated,
      closed: false,
      thread: true,
      owner: d.author.name,
    }))
  const items = data.items.map(item => {
    const link = data.links.find(l => l.number === item.number)
    const closed = item.state === 'closed'
    return {
      key: String(item.number),
      title: item.title,
      closed,
      owner: link?.bot.name || item.assignees[0],
      label:
        data.pending[item.number] ||
        status(link) ||
        (closed ? '已关闭' : item.assignees.length ? '已分配' : '待认领'),
      date: Date.parse(item.updated),
    }
  })
  return [...drafts, ...items].sort((a, b) => b.date - a.date)
}
function Welcome({ start }: { start: () => void }) {
  return (
    <div className="iw-welcome">
      <div className="iw-welcome-main">
        <div className="iw-welcome-icon">
          <GitBranch size={26} />
        </div>
        <h2>从一个想法开始迭代 Tandem</h2>
        <p>先和 Bot 聊清楚问题，再决定哪些内容公开到仓库。</p>
        <ol>
          {(
            [
              ['讨论提案', '选择一个角色，一起写清场景和验收条件。', MessagesSquare],
              ['发布与认领', '你确认发布后，再手选另一位 Bot 接手。', UserRoundCheck],
              ['生成需求', 'Bot 在独立工程准备需求，等你启动流程。', BookOpen],
              ['提交 PR', '核对改动后推送分支，在 GitHub 审查草稿。', GitPullRequest],
            ] as const
          ).map(([title, detail, Icon]) => (
            <li key={title}>
              <span>
                <Icon size={18} />
              </span>
              <div>
                <b>{title}</b>
                <p>{detail}</p>
              </div>
            </li>
          ))}
        </ol>
        <Button className="primary" onClick={start}>
          <MessageSquarePlus size={16} />
          开始讨论
        </Button>
      </div>
    </div>
  )
}

export function IssueWorkbench({
  focus,
  searchRef,
}: {
  focus?: number
  searchRef: RefObject<HTMLInputElement | null>
}) {
  const [data, setData] = useState<DeskView>()
  const [active, setActive] = useState(focus ? String(focus) : sessionStorage.getItem(last) || '')
  const [tab, setTab] = useState<'open' | 'closed'>()
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const count = useRef(0)
  const refresh = useCallback(async () => {
    const seq = ++count.current
    const result = await issue<DeskView>({ op: 'view' })
    if (seq === count.current) setData(result)
    return result
  }, [])
  const syncing = useRef(false)
  const synchronize = useCallback(async () => {
    if (syncing.current) return
    syncing.current = true
    try {
      await issue({ op: 'sync' })
      setError('')
    } catch (e) {
      setError(issueError(e))
    } finally {
      syncing.current = false
      await refresh()
    }
  }, [refresh])
  useEffect(() => {
    let timer = 0,
      mounted = true
    const off = window.tandem.listen(n => {
      if (n.kind === 'refresh') {
        clearTimeout(timer)
        timer = window.setTimeout(() => void refresh(), 60)
      }
    })
    void refresh()
      .then(r => {
        if (mounted && !Object.keys(r.pending).length) void synchronize()
      })
      .catch(e => setError(issueError(e)))
    return () => {
      mounted = false
      clearTimeout(timer)
      off()
    }
  }, [refresh, synchronize])
  function select(key: string) {
    setTab(undefined)
    setActive(key)
    setQuery('')
    sessionStorage.setItem(last, key)
  }
  if (!data)
    return (
      <main className="issue-workspace">
        <div className="iw-welcome">{error ? <Alert>{error}</Alert> : <LoaderCircle className="spin" />}</div>
      </main>
    )
  const all = records(data)
  const match = data.discussions.find(d => d.id === active)
  const key = match?.published ? String(match.published) : active
  const closed = tab ? tab === 'closed' : !!all.find(i => i.key === key)?.closed
  const entries = all.filter(
    i =>
      i.closed === closed &&
      (!query.trim() ||
        ('#' + i.key + ' ' + i.title + ' ' + i.label + ' ' + (i.owner || ''))
          .toLowerCase()
          .includes(query.trim().toLowerCase())),
  )
  const selected = !query && key === 'new' ? 'new' : (entries.find(i => i.key === key) || entries[0])?.key
  const entry = data.items.find(i => String(i.number) === selected)
  const draft = data.discussions.find(d => d.id === selected)
  const busy = !!data.pending.sync,
    viewer = data.viewer
  const start = () => select('new')
  return (
    <DeskContext.Provider
      value={{
        data,
        select,
        refresh: async () => {
          await refresh()
        },
        synchronize,
        offline: !!error,
      }}
    >
      <main className="issue-workspace">
        <header className="iw-header">
          <h1>
            <GitPullRequest size={20} />
            Issue 工作台
          </h1>
          <button
            className="iw-repo"
            title="在 GitHub 查看仓库 Issue"
            onClick={() => issue({ op: 'site', target: 'repo' })}
          >
            {repository}
            <ArrowUpRight size={13} />
          </button>
          <span className="grow" />
          {viewer && (
            <span
              className={cn('iw-account', !!error && 'stale')}
              title={
                (error ? '上次同步的账号' : '当前 GitHub 账号') +
                ' · ' +
                (viewer.write ? '可写入仓库' : '只读访问')
              }
            >
              {error ? '上次 ' : ''}@{viewer.login}
            </span>
          )}
          <Button
            aria-label="同步 GitHub"
            className="iw-sync"
            onClick={synchronize}
            disabled={!!Object.keys(data.pending).length}
            title={data.synced ? '上次同步 ' + when(data.synced) : '使用 GitHub CLI 同步'}
          >
            <RefreshCw size={14} className={busy ? 'spin' : ''} />
            <span>{busy ? '同步中' : '同步'}</span>
          </Button>
          <Button className="primary" onClick={start}>
            <MessageSquarePlus size={15} />
            讨论新 Issue
          </Button>
        </header>
        {error && (
          <div className="iw-connection">
            <Alert>
              {error} {data.synced ? '当前展示上次同步的记录。' : '仍可和 Bot 本地讨论。'}
            </Alert>
            <Button className="small" onClick={() => issue({ op: 'site', target: 'cli' })}>
              GitHub CLI <ArrowUpRight size={12} />
            </Button>
          </div>
        )}
        <div className="iw-body">
          <aside className="iw-side" aria-label="开发者记录">
            <div className="iw-search">
              <Search size={15} />
              <input
                type="search"
                ref={searchRef}
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="搜索标题、编号或 Bot"
                aria-label="搜索 Issue"
              />
              {!!query && (
                <IconButton title="清除搜索" onClick={() => setQuery('')}>
                  <X size={13} />
                </IconButton>
              )}
            </div>
            <nav aria-label="筛选 Issue">
              {(
                [
                  ['open', '进行中'],
                  ['closed', '已关闭'],
                ] as const
              ).map(([mode, name]) => (
                <button
                  key={mode}
                  aria-label={name}
                  aria-pressed={closed === (mode === 'closed')}
                  onClick={() => {
                    setTab(mode)
                    if (key === 'new') setActive('')
                  }}
                >
                  {name}
                  <b>{all.filter(i => i.closed === (mode === 'closed')).length}</b>
                </button>
              ))}
            </nav>
            <div className="iw-entries">
              {selected === 'new' && (
                <div className="iw-entry new">
                  <MessagesSquare size={16} />
                  <b>新讨论</b>
                </div>
              )}
              {entries.map(item => {
                const Icon = item.thread ? MessagesSquare : item.closed ? CircleCheck : CircleDot
                return (
                  <button
                    key={item.key}
                    title={item.title}
                    onClick={() => select(item.key)}
                    className={cn('iw-entry', item.key === selected && 'selected')}
                    aria-current={item.key === selected ? 'page' : undefined}
                  >
                    <span className="iw-entry-status">
                      <Icon size={14} />
                      {item.thread ? '本地讨论' : '#' + item.key}
                      <span className="grow" />
                      <small>{when(item.date)}</small>
                    </span>
                    <strong>{item.title}</strong>
                    <span className="iw-entry-foot">
                      <span>{item.label}</span>
                      {item.owner && <span className="ellipsis">{item.owner}</span>}
                      {item.key === selected && <Check size={13} />}
                    </span>
                  </button>
                )
              })}
              {!entries.length && selected !== 'new' && (
                <div className="iw-blank">
                  <Inbox size={22} />
                  {query
                    ? '没有匹配的记录'
                    : busy
                      ? '正在同步…'
                      : closed
                        ? '暂无已关闭的 Issue'
                        : '暂无进行中的 Issue'}
                </div>
              )}
            </div>
          </aside>
          <section className="iw-main" aria-label="Issue 详情">
            {entry ? (
              <IssueDetail key={entry.number} item={entry} />
            ) : draft || selected === 'new' ? (
              <Discussion key={selected} draft={draft} />
            ) : (
              <Welcome start={start} />
            )}
          </section>
        </div>
      </main>
    </DeskContext.Provider>
  )
}
