import { useEffect, useState, type Ref } from 'react'
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  FileStack,
  LockKeyhole,
  MessagesSquare,
  Paperclip,
  Search,
  X,
} from 'lucide-react'
import { names } from '../shared/types'
import type { Step, Summary, Workflow } from '../shared/types'
import { stagesOf, summary } from '../shared/workflow'
import { api, Button, cn, CopyButton, Empty, IconButton, Markdown, StateTag, useStudio, when } from './ui'

export function ArchiveAction({ item, disabled = false }: { item: Summary | Workflow; disabled?: boolean }) {
  const { archive } = useStudio()
  const [saving, setSaving] = useState(false)
  if (item.demo) return null
  const busy = ('running' in item ? item : summary(item)).running > 0
  return (
    <IconButton
      className="archive-action"
      disabled={busy || disabled || saving}
      title={busy ? '运行结束后可归档' : item.chat ? '归档对话' : '归档需求'}
      onClick={async () => {
        setSaving(true)
        try {
          await archive(item.id)
        } finally {
          setSaving(false)
        }
      }}
    >
      <Archive size={15} />
    </IconButton>
  )
}

const groups = ['全部', '需求', '对话'] as const
export function ArchiveView({ searchRef }: { searchRef: Ref<HTMLInputElement> }) {
  const { archives, home } = useStudio()
  const [group, filter] = useState<(typeof groups)[number]>('全部')
  const [query, search] = useState('')
  const [selection, select] = useState<string>()
  const matches = (item: Summary, tab: typeof group) =>
    tab === '全部' || (tab === '对话' ? !!item.chat : !item.chat)
  const items = archives.filter(
    s =>
      matches(s, group) &&
      [s.name, s.chat ? '' : s.root, s.stage, s.current, s.owner]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  const selected = items.find(i => i.id === selection) ?? items[0]
  return (
    <main className="archive-view">
      <header className="archive-heading">
        <h1>归档</h1>
        <p>在这里回看需求和对话。恢复后可继续处理。</p>
      </header>
      {!archives.length ? (
        <Empty icon={Archive} title="暂无归档">
          <p>在侧栏将鼠标移到需求或对话上，点击归档图标即可收起。</p>
          <Button onClick={home}>返回工作台</Button>
        </Empty>
      ) : (
        <div className="archive-browser">
          <section className="archive-index" aria-label="归档列表">
            <div className="desk-search">
              <Search size={15} />
              <input
                ref={searchRef}
                type="search"
                aria-label="搜索归档"
                placeholder="搜索归档"
                value={query}
                onChange={e => search(e.target.value)}
              />
              {query && (
                <IconButton title="清除归档搜索" onClick={() => search('')}>
                  <X size={13} />
                </IconButton>
              )}
            </div>
            <div className="archive-tabs">
              {groups.map(g => (
                <button key={g} aria-pressed={group === g} onClick={() => filter(g)}>
                  {g}
                  <small>{archives.filter(s => matches(s, g)).length}</small>
                </button>
              ))}
            </div>
            <div className="archive-items">
              {items.map(s => {
                const Icon = s.chat ? MessagesSquare : FileStack
                return (
                  <button
                    key={s.id}
                    data-archive={s.id}
                    aria-pressed={s.id === selected?.id}
                    onClick={() => select(s.id)}
                    title={s.name}
                  >
                    <span className={cn('glyph', s.chat ? 'violet' : 'blue')}>
                      <Icon size={16} />
                    </span>
                    <span className="grow">
                      <b className="ellipsis">{s.name}</b>
                      <small>
                        {s.chat ? '对话' : '需求'} · {when(s.archivedAt!)}
                      </small>
                    </span>
                  </button>
                )
              })}
              {!items.length && <p className="hint">没有匹配的归档</p>}
            </div>
          </section>
          {selected ? (
            <Preview key={selected.id} item={selected} />
          ) : (
            <Empty icon={Search} title="没有匹配的归档">
              <Button
                onClick={() => {
                  filter('全部')
                  search('')
                }}
              >
                查看全部归档
              </Button>
            </Empty>
          )}
        </div>
      )}
    </main>
  )
}

function Preview({ item }: { item: Summary }) {
  const { restore } = useStudio()
  const [flow, setFlow] = useState<Workflow>()
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  useEffect(() => {
    let current = true
    void api<Workflow>({ cmd: 'readArchive', flow: item.id }).then(
      data => {
        if (current) setFlow(data)
      },
      reason => {
        if (current) fail(reason.message)
      },
    )
    return () => {
      current = false
    }
  }, [item.id])
  return (
    <section className="archive-preview" aria-label="归档预览">
      <header>
        <div className="grow">
          <h2>{item.name}</h2>
          <small>
            <LockKeyhole size={12} />
            只读<span>·</span>
            {when(item.archivedAt!)} 归档
          </small>
        </div>
        <Button
          className="primary"
          disabled={busy}
          onClick={async () => {
            wait(true)
            try {
              await restore(item.id)
            } finally {
              wait(false)
            }
          }}
        >
          <ArchiveRestore size={15} />
          恢复并打开
        </Button>
      </header>
      <div className="archive-content">
        {!flow ? (
          <p>{error || '正在读取…'}</p>
        ) : flow.chat ? (
          <Messages step={flow.steps[0]} />
        ) : (
          <ArchivedJob flow={flow} />
        )}
      </div>
    </section>
  )
}

function Messages({ step }: { step: Step }) {
  const messages = step.messages.filter(m => m.role !== 'notice')
  if (!messages.length) return <p>暂无对话记录</p>
  return (
    <div className="archive-messages">
      {messages.map(m => (
        <article key={m.id}>
          <header>
            <b>{m.role === 'human' ? '我' : m.agent ? names[m.agent] : step.bot?.name || 'Agent'}</b>
            <small>{when(m.at)}</small>
            <CopyButton text={m.text} />
          </header>
          {m.role === 'ai' ? <Markdown text={m.text} /> : <div className="archive-text">{m.text}</div>}
        </article>
      ))}
    </div>
  )
}

function ArchivedJob({ flow: w }: { flow: Workflow }) {
  const completed = w.steps.filter(s => s.status === 'done').length
  return (
    <>
      <div className="archive-intro">
        <h3>需求目标</h3>
        {w.goal && <p className="archive-text">{w.goal}</p>}
        <small>{w.root}</small>
      </div>
      {!!w.materials.length && (
        <section>
          <h3>
            需求资料 <small>{w.materials.length}</small>
          </h3>
          {w.materials.map(m => (
            <details key={m.id}>
              <summary>
                <ChevronRight size={14} />
                <Paperclip size={14} />
                <span className="ellipsis">{m.name}</span>
              </summary>
              <div className="archive-text">{[m.url, m.content].filter(Boolean).join('\n')}</div>
            </details>
          ))}
        </section>
      )}
      <section>
        <h3>
          节点记录{' '}
          <small>
            已完成 {completed} / {w.steps.length}
          </small>
        </h3>
        {stagesOf(w).map((stage, i) => {
          const steps = w.steps.filter(s => s.phase === i)
          return (
            steps.length > 0 && (
              <div className="archive-stage" key={i}>
                <h4>{stage}</h4>
                {steps.map(step => (
                  <ArchivedStep key={step.id} flow={w} step={step} />
                ))}
              </div>
            )
          )
        })}
      </section>
    </>
  )
}

function ArchivedStep({ flow, step }: { flow: Workflow; step: Step }) {
  const [expanded, expand] = useState(false)
  return (
    <details onToggle={e => expand(e.currentTarget.open)}>
      <summary>
        <ChevronRight size={14} />
        <span className="grow ellipsis">{step.title}</span>
        {step.revisions.length > 0 && <small>{step.revisions.length} 版产出</small>}
        <StateTag s={step} w={flow} plain />
      </summary>
      {expanded && (
        <div className="archive-node">
          {step.lastError && <p className="red">{step.lastError}</p>}
          {step.revisions.map((r, index) => (
            <article key={r.id}>
              <header>
                <b>产出 v{index + 1}</b>
                <small>{when(r.at)}</small>
                <CopyButton text={r.content} />
              </header>
              <Markdown text={r.content} />
            </article>
          ))}
          {step.messages.length > 0 && <Messages step={step} />}
          {!step.messages.length && !step.revisions.length && !step.lastError && (
            <p>该节点还没有对话或产出。</p>
          )}
        </div>
      )}
    </details>
  )
}
