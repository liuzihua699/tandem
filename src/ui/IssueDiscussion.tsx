import { useState, useRef, useEffect } from 'react'
import {
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  Bot as BotIcon,
  Eye,
  FilePenLine,
  Globe,
  MessagesSquare,
  NotebookPen,
  Save,
  Settings2,
  Trash2,
  UserRound,
} from 'lucide-react'
import { allBots } from '../shared/bots'
import { describeExecution, problemWithChoice } from '../shared/execution'
import { proposalSchema, repository, type Proposal } from '../shared/issues'
import { cn, Button, IconButton, Markdown, time, useStudio } from './ui'
import { BotSelect } from './Agents'
import {
  Alert,
  Busy,
  DraftFields,
  issue,
  Milestones,
  PrivateHint,
  type Thread,
  useDesk,
  useSession,
  useTask,
} from './IssueUI'

export function Messages({ draft }: { draft: Thread }) {
  return (
    <div className="iw-messages">
      {draft.messages.map((m, i) => {
        const mine = m.role === 'human'
        const generated =
          m.role === 'ai' && draft.messages[i - 1]?.text === '请整理一份可公开的 Issue 供我核对。'
        return (
          <div key={m.id} className={cn('iw-msg', mine && 'mine')}>
            <header>
              {mine ? <UserRound size={15} /> : <BotIcon size={15} />}
              <b>{mine ? '我' : draft.author.name}</b>
              <time>{time(m.at)}</time>
            </header>
            {generated ? (
              <p className="iw-produced">
                <NotebookPen size={14} />
                {m.text.trim().startsWith('{') || m.text.trim().startsWith('```')
                  ? '已整理提案，等待核对。'
                  : '整理结果需要重试。'}
              </p>
            ) : mine ? (
              <div className="iw-bubble">{m.text}</div>
            ) : (
              <Markdown text={m.text} />
            )}
          </div>
        )
      })}
    </div>
  )
}

function ProposalEditor({ draft, back }: { draft: Thread; back: () => void }) {
  const { data, select, synchronize, offline } = useDesk()
  const { confirm, toast } = useStudio()
  const task = useTask()
  const k = 'edit.' + draft.id
  const [extra, saveEdit] = useSession(k)
  const [show, setShow] = useState(false)
  const [value, setValue] = useState<Proposal>(() => {
    if (extra)
      try {
        const saved = JSON.parse(extra)
        if (saved.updated === draft.updated) return saved.value
      } catch {}
    return draft.proposal!
  })
  const who = data.viewer,
    pending = draft.pending,
    status = data.pending[draft.id]
  const valid = proposalSchema.safeParse(value).success
  const blocked = !!status || task.busy
  async function publish() {
    if (
      !who ||
      !valid ||
      !(await confirm({
        title: '公开发布到 GitHub？',
        body:
          '将以 @' +
          who.login +
          ' 的身份在 ' +
          repository +
          ' 公开发布「' +
          value.title +
          '」及当前正文。\n\n只包含核对过的提案和用于防重复的隐藏编号。请确认没有密钥、内部网址或个人信息。',
        ok: '确认公开发布',
      }))
    )
      return
    await task.run(async () => {
      const n = await issue<number>({ op: 'publish', id: draft.id, proposal: value, viewerId: who.id })
      saveEdit('')
      select(String(n))
      toast('已发布 Issue #' + n + '，请指定认领 Bot。')
    })
  }
  return (
    <div className="iw-proposal">
      <div className="iw-scroll">
        <div className="iw-sheet">
          <div className="iw-heading">
            <h2>核对公开提案</h2>
            <span className="grow" />
            <Button className="small" onClick={() => setShow(!show)}>
              {show ? (
                <>
                  <FilePenLine size={14} />
                  编辑
                </>
              ) : (
                <>
                  <Eye size={14} />
                  预览
                </>
              )}
            </Button>
          </div>
          <p className="iw-note">
            由 {draft.author.name} 根据讨论整理。可直接调整标题和正文，再检查是否含有私密信息。
          </p>
          {show ? (
            <div className="iw-preview">
              <h2>{value.title}</h2>
              <Markdown text={value.body} document />
            </div>
          ) : (
            <DraftFields
              value={value}
              onChange={v => {
                task.clear()
                setValue(v)
                saveEdit(JSON.stringify({ updated: draft.updated, value: v }))
              }}
              disabled={blocked || !!pending}
            />
          )}
          {status && <Busy label={status} />}
          <Alert>{task.error || draft.error}</Alert>
          {pending && (
            <div className="iw-hold">
              <b>尚未收到 GitHub 回执</b>
              <p>
                {pending.checked
                  ? '上次同步未找到对应编号。请到仓库核对后再决定是否重新提交。'
                  : '该提案可能已发布，请先同步找回记录。'}
              </p>
              <div className="iw-actions">
                <Button onClick={synchronize} disabled={!!data.pending.sync}>
                  重新同步
                </Button>
                <Button onClick={() => issue({ op: 'site', target: 'repo' })}>
                  查看仓库
                  <ArrowUpRight size={13} />
                </Button>
                {pending.checked && (
                  <Button
                    onClick={() =>
                      task.run(async () => {
                        if (
                          await confirm({
                            title: '确认仓库中没有这条 Issue？',
                            body: '若之前的提交已被接受，再次发布可能产生重复记录。核对后才可恢复编辑。',
                            ok: '恢复编辑',
                          })
                        )
                          await issue({ op: 'allowRetry', id: draft.id })
                      })
                    }
                  >
                    恢复编辑
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
      <div className="iw-footer">
        <span className="iw-caption">
          <Globe size={14} />
          {who ? '@' + who.login + ' · 公开仓库' : '请先同步 GitHub'}
        </span>
        <span className="grow" />
        <Button onClick={back} disabled={blocked}>
          <ArrowLeft size={14} />
          返回讨论
        </Button>
        {!pending && (
          <>
            <Button
              disabled={!valid || blocked}
              onClick={() =>
                task.run(async () => {
                  await issue({ op: 'save', id: draft.id, proposal: value })
                  saveEdit('')
                  toast('已保存到本机')
                })
              }
            >
              <Save size={14} />
              保存提案
            </Button>
            <Button
              className="primary"
              disabled={!valid || !who || offline || blocked || !!data.pending.sync}
              onClick={publish}
            >
              发布 Issue
              <ArrowUpRight size={15} />
            </Button>
          </>
        )}
      </div>
    </div>
  )
}

export function Discussion({ draft }: { draft?: Thread }) {
  const { data, select } = useDesk()
  const { settings, open, confirm } = useStudio()
  const task = useTask()
  const [pick, choose] = useState('builtin-analysis')
  const author = draft?.author || allBots(settings).find(b => b.id === pick)
  const list = useRef<HTMLDivElement>(null)
  const [text, setText] = useSession('input.' + (draft?.id || 'new'))
  const [review, setReview] = useState(true)
  const [live, stream] = useState('')
  const editing = review && !!draft?.proposal
  const status = draft && data.pending[draft.id]
  const response = status === '正在讨论'
  const hasAnswer = draft?.messages.some(m => m.role === 'ai')
  const problem = author && problemWithChoice(settings, { bot: author })
  const blocked = !!status || task.busy
  const sticky = useRef(true)
  useEffect(() => {
    if (list.current && sticky.current) list.current.scrollTop = list.current.scrollHeight
  }, [draft?.messages.length, status, editing, live])
  useEffect(() => {
    stream('')
    if (!draft?.run || !response) return
    return window.tandem.listen(n => {
      if (n.kind !== 'trace' || n.runId !== draft.run || n.event.kind !== 'output') return
      const next = n.event.detail || ''
      if (next) stream(v => (n.event.title === '正在回复' ? v + next : next).slice(-8000))
    })
  }, [draft?.run, response])
  async function discard() {
    if (
      !draft ||
      !(await confirm({
        title: '删除这次本地讨论？',
        body: '会同时移除这次讨论的消息、运行记录和未发布的提案。',
        ok: '删除讨论',
        danger: true,
      }))
    )
      return
    await task.run(async () => {
      await issue({ op: 'discard', id: draft.id })
      setText('')
      sessionStorage.removeItem('tandem.issues.edit.' + draft.id)
      select('')
    })
  }
  async function send() {
    if (!author || !text.trim() || blocked || problem || draft?.pending) return
    if (
      draft?.proposal &&
      !(await confirm({
        title: '继续讨论并重新整理？',
        body: '这条消息会让原提案过期，之前的提案编辑将清除。讨论后可以重新整理。',
        ok: '继续讨论',
      }))
    )
      return
    const value = text.trim()
    sticky.current = true
    await task.run(async () => {
      const id = draft?.id || (await issue<string>({ op: 'begin', botId: author.id }))
      sessionStorage.removeItem('tandem.issues.edit.' + id)
      setText('')
      if (!draft) select(id)
      try {
        await issue({ op: 'say', id, text: value })
      } catch (e) {
        if (!draft) sessionStorage.setItem('tandem.issues.input.' + id, value)
        else setText(value)
        throw e
      }
    })
  }
  return (
    <>
      <div className="iw-topline">
        <Milestones step={0} />
        <span className="grow" />
        <PrivateHint />
        {draft && !draft.pending && (
          <IconButton title="删除讨论" onClick={discard} disabled={blocked}>
            <Trash2 size={15} />
          </IconButton>
        )}
      </div>
      {draft && editing ? (
        <ProposalEditor draft={draft} back={() => setReview(false)} />
      ) : (
        <>
          <div
            className="iw-scroll iw-chat"
            ref={list}
            onScroll={e => {
              const el = e.currentTarget
              sticky.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100
            }}
          >
            <div className="iw-sheet">
              {!draft ? (
                <div className="iw-pick">
                  <h2>想让 Tandem 有什么变化？</h2>
                  <p className="iw-note">先和一个 Bot 讨论。整理后的提案由你核对，再发布到公开仓库。</p>
                  <div className="iw-label">
                    <b>提案 Bot</b>
                    <span className="grow" />
                    <button className="iw-text" onClick={() => open({ name: 'settings', tab: 'bots' })}>
                      <Settings2 size={13} />
                      管理 Bot
                    </button>
                  </div>
                  <BotSelect
                    bot={author}
                    label="提案 Bot"
                    empty="选择讨论角色"
                    change={b => choose(b?.id || '')}
                    disabled={blocked}
                  />
                  {author && (
                    <p className="iw-caption">
                      <BotIcon size={14} />
                      {describeExecution(settings, { bot: author })}
                    </p>
                  )}
                </div>
              ) : (
                <>
                  <div className="iw-author">
                    <BotIcon size={16} />
                    <b>{author?.name}</b>
                    <span className="ellipsis">{author && describeExecution(settings, { bot: author })}</span>
                  </div>
                  <Messages draft={draft} />
                  {response && live && <Markdown text={live} />}
                  {status && <Busy label={status} stop={draft.run ? draft.id : undefined} />}
                </>
              )}
              <Alert>{task.error || draft?.error || problem}</Alert>
            </div>
          </div>
          <div className="iw-composer">
            <div className="iw-compose-box">
              <textarea
                aria-label="描述你的想法"
                rows={3}
                maxLength={24000}
                placeholder={
                  draft
                    ? '补充细节，或点击「整理为 Issue」…'
                    : '说说你遇到的问题、出现在哪一步，以及希望发生什么…'
                }
                value={text}
                onChange={e => setText(e.target.value)}
                disabled={!!draft?.pending}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void send()
                  }
                }}
              />
              <div className="iw-actions">
                {draft && hasAnswer ? (
                  <Button
                    className="soft small"
                    disabled={blocked || (!draft.proposal && !!text.trim())}
                    onClick={() => {
                      setReview(true)
                      if (!draft.proposal) void task.run(() => issue({ op: 'propose', id: draft.id }))
                    }}
                  >
                    {draft.proposal ? (
                      <>
                        <NotebookPen size={14} />
                        查看提案
                      </>
                    ) : (
                      <>
                        <MessagesSquare size={14} />
                        整理为 Issue
                      </>
                    )}
                  </Button>
                ) : (
                  <small>Enter 发送，Shift + Enter 换行</small>
                )}
                <span className="grow" />
                <Button
                  className="primary iw-send"
                  title="发送想法"
                  aria-label="发送想法"
                  disabled={!text.trim() || !!problem || blocked || !author || !!draft?.pending}
                  onClick={send}
                >
                  <ArrowUp size={18} />
                </Button>
              </div>
            </div>
            {draft?.pending && <p className="iw-note">请在提案中核对上次提交的结果。</p>}
          </div>
        </>
      )}
    </>
  )
}
