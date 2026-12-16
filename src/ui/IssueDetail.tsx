import { useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Bot as BotIcon,
  Check,
  ChevronDown,
  CircleCheck,
  CircleDot,
  FolderOpen,
  GitBranch,
  GitMerge,
  GitPullRequest,
  MessagesSquare,
  Settings2,
  UserRoundCheck,
} from 'lucide-react'
import { allBots } from '../shared/bots'
import { describeExecution, problemWithChoice } from '../shared/execution'
import { issueBranch, type Issue, type IssueLink, type PullPreview, type Brief } from '../shared/issues'
import { api, cn, Button, IconButton, Markdown, useStudio, when } from './ui'
import { BotSelect } from './Agents'
import { Alert, Busy, issue, Milestones, useDesk, useTask } from './IssueUI'
import { releaseText } from '../shared/issue-release'
import { IssuePull } from './IssuePull'
import { Messages } from './IssueDiscussion'

function Claim({ item, link, exclude }: { item: Issue; link?: IssueLink; exclude?: string }) {
  const { data, offline } = useDesk()
  const { settings, open, confirm, toast } = useStudio()
  const [pick, choose] = useState(link?.bot.id || '')
  const selected = allBots(settings).find(b => b.id === pick && b.id !== exclude)
  const task = useTask()
  const viewer = data.viewer
  const number = item.number
  const status = data.pending[number]
  const pending = !!status || task.busy
  const self = viewer && item.assignees.includes(viewer.login)
  const blocked = !viewer
    ? '请先连接 GitHub。'
    : offline
      ? '请先同步 GitHub，核对负责人。'
      : !viewer.write
        ? '认领和创建 PR 需要仓库写入权限。'
        : link && link.actor.id !== viewer.id
          ? '请切换回认领账号 @' + link.actor.login + '。'
          : !self && item.assignees.length
            ? '已有负责人 @' + item.assignees.join('、@') + '。如需接手，请先在 GitHub 调整。'
            : selected
              ? problemWithChoice(settings, { bot: selected })
              : ''
  async function claim() {
    if (!selected || !viewer || blocked || pending) return
    if (
      !(await confirm({
        title: '让「' + selected.name + '」接手 #' + number + '？',
        body:
          (self ? 'GitHub 负责人保持为 @' : '将在 GitHub 上将此 Issue 分配给 @') +
          viewer.login +
          '。\n\n「' +
          selected.name +
          '」将在单独的上下文里阅读公开标题和正文，整理需求并准备独立工程。是否启动开发由你决定。',
        ok: '确认认领',
      }))
    )
      return
    await task.run(async () => {
      await issue({ op: 'claim', number, botId: selected.id, viewerId: viewer.id })
      toast('已生成需求，点击「打开需求」后可开始迭代。')
    })
  }
  return (
    <div className="iw-card iw-claim">
      <div className="iw-heading">
        <UserRoundCheck size={18} />
        <h3>{link ? '继续生成需求' : '指定认领 Bot'}</h3>
        <span className="grow" />
        <button className="iw-text" onClick={() => open({ name: 'settings', tab: 'bots' })}>
          <Settings2 size={13} />
          管理 Bot
        </button>
      </div>
      <p className="iw-note">
        {!item.assignees.length &&
          viewer?.write &&
          !offline &&
          '认领后，GitHub 负责人将是 @' + viewer.login + '。'}
        {exclude ? '请选另一位 Bot，只交接公开内容。' : 'Bot 将在独立上下文里整理需求。'}
      </p>
      <div className="iw-pair">
        <BotSelect
          label="认领 Bot"
          empty="手动选择认领 Bot"
          bot={selected}
          exclude={exclude}
          change={b => {
            choose(b?.id || '')
            task.clear()
          }}
          disabled={pending}
        />
        <Button
          className="primary"
          onClick={claim}
          disabled={pending || !!data.pending.sync || !selected || !!blocked}
        >
          {link ? '继续生成需求' : '认领并生成需求'}
          <ArrowRight size={14} />
        </Button>
      </div>
      {selected && (
        <div className="iw-caption">
          <BotIcon size={14} />
          {describeExecution(settings, { bot: selected })}
        </div>
      )}
      {status ? (
        <Busy label={status} stop={status === '整理需求' ? String(number) : undefined} />
      ) : (
        <Alert>{task.error || blocked || link?.error}</Alert>
      )}
    </div>
  )
}

function BriefSection({ brief }: { brief: Brief }) {
  return (
    <details className="iw-disclosure" open>
      <summary>
        <BookOpen size={16} />
        需求说明
        <span className="grow" />
        <ChevronDown size={15} />
      </summary>
      <div className="iw-brief">
        <p>{brief.goal}</p>
        {brief.release && (
          <section>
            <h4>认领预判 · {brief.release.level}</h4>
            <p>{releaseText[brief.release.level]}</p>
            <p>{brief.release.reason}</p>
          </section>
        )}
        {(
          [
            ['范围与边界', brief.scope],
            ['验收条件', brief.criteria],
            ['待确认', brief.questions],
          ] as const
        ).map(([label, items]) =>
          items.length ? (
            <section key={label}>
              <h4>{label}</h4>
              <ul>
                {items.map((v, i) => (
                  <li key={i}>
                    {label === '验收条件' && <Check size={14} />}
                    {v}
                  </li>
                ))}
              </ul>
            </section>
          ) : null,
        )}
      </div>
    </details>
  )
}

function Demand({ item, link }: { item: Issue; link: IssueLink }) {
  const { data, offline } = useDesk()
  const { sync, summaries, archives, restore, confirm } = useStudio()
  const task = useTask()
  const [preview, setPreview] = useState<PullPreview>()
  const viewer = data.viewer,
    n = item.number
  const demand = summaries.find(s => s.id === link.flow)
  const archived = archives.find(s => s.id === link.flow)
  const status = data.pending[n]
  const busy = !!status || task.busy
  const pull = link.pull
  const intent = link.submission
  const waiting = intent?.next ?? (!pull ? intent : undefined)
  const canUpdate = pull && ['draft', 'open'].includes(pull.state) && pull.sha === intent?.sha
  const warning = archived
    ? '需求已归档。恢复后可以继续迭代。'
    : item.state === 'closed'
      ? 'Issue 已关闭。'
      : !viewer || viewer.id !== link.actor.id
        ? '请使用认领账号 @' + link.actor.login + ' 同步。'
        : !viewer.write
          ? '本次操作需要仓库写入权限。'
          : !item.assignees.includes(viewer.login)
            ? '负责人有变化，请先在 GitHub 核对。'
            : demand?.running || demand?.auto
              ? '请暂停调度并等待节点结束后再准备 PR。'
              : ''
  const changed = item.title !== link.source.title || item.body !== link.source.body
  async function retry() {
    if (
      !viewer ||
      !waiting ||
      !(await confirm({
        title: '重试同一个提交？',
        body:
          '核对并继续提交已确认的版本 ' +
          waiting.sha.slice(0, 10) +
          (waiting.release ? '（已确认 ' + waiting.release.level + '）' : '') +
          '。如果 GitHub 已创建此 PR，将直接找回。不会包含确认后的新改动。',
        ok: '继续提交',
      }))
    )
      return
    await task.run(() => issue({ op: 'retryPull', number: n, viewerId: viewer.id }))
  }
  return (
    <>
      <div className="iw-card iw-demand">
        <div className="iw-heading">
          <BookOpen size={17} />
          <h3>
            {archived
              ? '需求已归档'
              : demand?.done === demand?.total && demand
                ? '需求已完成'
                : demand?.running
                  ? '需求运行中'
                  : '关联需求'}
          </h3>
          <span className="grow" />
          {demand && (
            <span className="iw-fraction">
              {demand.done} / {demand.total} 节点
            </span>
          )}
        </div>
        <h3 className="iw-demand-title">{demand?.name || archived?.name || link.brief?.name}</h3>
        <div className="iw-meta">
          <span>
            <BotIcon size={14} />
            {link.bot.name} 认领
          </span>
          <span title={link.project?.root}>
            <GitBranch size={13} />
            {issueBranch(n)}
          </span>
          {!archived && link.flow && (
            <IconButton
              title="打开独立工程"
              onClick={() => api({ cmd: 'open', what: 'project', flow: link.flow })}
            >
              <FolderOpen size={15} />
            </IconButton>
          )}
        </div>
        <div className="iw-actions">
          {archived ? (
            <Button onClick={() => restore(archived.id, false)}>恢复需求</Button>
          ) : (
            <Button className="primary" onClick={() => sync(link.flow, true)}>
              打开需求
              <ArrowRight size={14} />
            </Button>
          )}
          {(!intent || canUpdate) && !waiting && !archived && (
            <Button
              onClick={() =>
                task.run(async () => setPreview(await issue<PullPreview>({ op: 'preview', number: n })))
              }
              disabled={busy || !!data.pending.sync || !!warning || offline}
              title={warning}
            >
              <GitPullRequest size={14} />
              {canUpdate ? '更新 PR' : '准备 PR'}
            </Button>
          )}
          {pull && (
            <Button onClick={() => issue({ op: 'open', target: 'pull', number: pull.number })}>
              <GitPullRequest size={14} />
              查看 PR #{pull.number}
              <ArrowUpRight size={13} />
            </Button>
          )}
        </div>
        {pull && (
          <div className={cn('iw-pull-state', pull.state === 'merged' && 'merged')}>
            {pull.state === 'merged' ? <GitMerge size={15} /> : <GitPullRequest size={15} />}
            {
              { merged: 'PR 已合并', open: 'PR 待审查', draft: 'PR 草稿已创建', closed: 'PR 已关闭，未合并' }[
                pull.state
              ]
            }{' '}
            · #{pull.number}
            {pull.release && ' · ' + pull.release.level}
          </div>
        )}
        {pull?.releaseError && <Alert>{pull.releaseError}</Alert>}
        {waiting && !status && (
          <div className="iw-hold">
            <b>核对上次提交 · {waiting.sha.slice(0, 10)}</b>
            <p>{waiting.title}。重试仅推送上次确认的版本。</p>
            <Button onClick={retry} disabled={!!warning || busy || !!data.pending.sync || offline}>
              核对并重试
            </Button>
          </div>
        )}
        {status && <Busy label={status} />}
        {!busy && <Alert>{task.error || link.error || ((!pull || canUpdate) && warning)}</Alert>}
        {changed && (
          <Alert>GitHub 上的标题或正文有更新。需求保留认领时的资料，请在提交前核对下方最新内容。</Alert>
        )}
      </div>
      {link.brief && <BriefSection brief={link.brief} />}
      {preview && !waiting && (!intent || canUpdate) && (
        <IssuePull item={item} link={link} initial={preview} close={() => setPreview(undefined)} />
      )}
    </>
  )
}

export function IssueDetail({ item }: { item: Issue }) {
  const { data } = useDesk()
  const link = data.links.find(l => l.number === item.number)
  const author = data.discussions.find(d => d.published === item.number)
  const closed = item.state === 'closed'
  const body = item.body.replace(/\s*<!-- tandem-issue:[a-f0-9-]+ -->\s*$/i, '')
  return (
    <>
      <div className="iw-topline">
        <Milestones step={link?.pull ? 3 : link?.flow ? 2 : 1} done={link?.pull?.state === 'merged'} />
        <span className="grow" />
        <button
          className="iw-text"
          onClick={() => issue({ op: 'open', target: 'issue', number: item.number })}
        >
          在 GitHub 查看
          <ArrowUpRight size={14} />
        </button>
      </div>
      <div className="iw-scroll">
        <article className="iw-sheet iw-detail">
          <div className={cn('iw-state', closed && 'closed')}>
            {closed ? <CircleCheck size={15} /> : <CircleDot size={15} />}#{item.number} ·{' '}
            {closed ? '已关闭' : '开放中'}
            {item.labels.map((label, i) => (
              <span className="iw-tag" key={i}>
                {label}
              </span>
            ))}
          </div>
          <h2>{item.title}</h2>
          <div className="iw-meta">
            <span>@{item.author} 提出</span>
            <span>更新于 {when(Date.parse(item.updated))}</span>
            {!!item.assignees.length && <span>负责人 @{item.assignees.join('、@')}</span>}
          </div>
          {link?.flow ? (
            <Demand item={item} link={link} />
          ) : (
            !closed && <Claim item={item} link={link} exclude={author?.author.id} />
          )}
          <section className="iw-public">
            <h3>Issue 正文</h3>
            {body ? <Markdown text={body} document /> : <p className="iw-note">这条 Issue 没有填写正文。</p>}
          </section>
          {author && (
            <details className="iw-disclosure">
              <summary>
                <MessagesSquare size={15} />
                本地讨论 · {author.author.name}
                <span className="grow" />
                <ChevronDown size={15} />
              </summary>
              <Messages draft={author} />
            </details>
          )}
        </article>
      </div>
    </>
  )
}
