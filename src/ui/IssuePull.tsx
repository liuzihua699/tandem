import { useMemo, useState } from 'react'
import { ArrowRight, ChevronDown, FileCode2, GitBranch, GitPullRequest, RefreshCw, Tags } from 'lucide-react'
import { type Issue, type IssueLink, type PullPreview, checkPullText, repository } from '../shared/issues'
import { releaseLevels, type ReleaseLevel } from '../shared/version'
import { releaseText, releaseWarnings, type ReleaseReview } from '../shared/issue-release'
import { reviewFiles } from '../shared/issue-diff'
import { Button, Modal, Select, useStudio } from './ui'
import { Alert, Busy, DraftFields, issue, issueError, useDesk, useSession, useTask } from './IssueUI'

function Changes({ preview }: { preview: PullPreview }) {
  const patches = useMemo(() => reviewFiles(preview), [preview])
  const [chosen, choose] = useState('')
  const file = patches.find(i => i.path === chosen)
  const current = file ? [file] : patches
  const totals = current.reduce((t, p) => ({ add: t.add + p.add, remove: t.remove + p.remove }), {
    add: 0,
    remove: 0,
  })
  const text = file?.text ?? preview.diff
  // Avoid thousands of React elements when checking a large change.
  const lines = useMemo(() => text.split('\n', 4001), [text])
  return (
    <>
      {!!patches.length && (
        <div className="iw-select-file">
          <Select aria-label="查看文件差异" value={chosen} onChange={e => choose(e.target.value)}>
            <option value="">全部变更 · {patches.length} 个文件</option>
            {patches.map(p => (
              <option key={p.path} value={p.path}>
                {p.path}
              </option>
            ))}
          </Select>
          <b className="added">+{totals.add}</b>
          <b className="removed">−{totals.remove}</b>
        </div>
      )}
      <pre key={chosen} className="iw-diff" aria-label="本次变更" tabIndex={0}>
        {lines.length > 4000
          ? text
          : lines.map((line, i) => {
              const tone = line.startsWith('diff --git ')
                ? 'file'
                : line.startsWith('@@ ')
                  ? 'hunk'
                  : line[0] === '+'
                    ? 'added'
                    : line[0] === '-'
                      ? 'removed'
                      : ''
              return (
                <span key={i} className={tone}>
                  {line}
                  {i < lines.length - 1 ? '\n' : ''}
                </span>
              )
            })}
      </pre>
      {chosen && (
        <p className="iw-caution">正在查看单个文件，提交仍将包含全部 {preview.files.length} 个文件。</p>
      )}
    </>
  )
}

function ReleasePanel({
  review,
  level,
  choose,
  busy,
  notes,
  acknowledged,
  acknowledge,
}: {
  review: ReleaseReview
  level?: ReleaseLevel
  choose: (level: ReleaseLevel) => void
  busy: boolean
  notes: string[]
  acknowledged: boolean
  acknowledge: (acknowledged: boolean) => void
}) {
  const { recommended, remote, signals } = review
  const source =
    remote?.source === 'label'
      ? 'GitHub 标签 · release:' + remote.level
      : remote?.source === 'marker'
        ? 'PR 说明首行 · ' + remote.level
        : remote
          ? '未指定级别 · 默认 patch'
          : recommended?.level === level && level
            ? '已按集成验证预选'
            : level
              ? '手动选择'
              : '待手动选择'
  return (
    <section className="iw-release" aria-label="发布核对">
      <div className="iw-release-row">
        <Tags size={15} />
        <strong>合并后发布</strong>
        <span className="grow" />
        <span>{source}</span>
      </div>
      {remote ? (
        <b>{releaseText[remote.level]}</b>
      ) : (
        <Select
          aria-label="合并后发布"
          value={level ?? ''}
          disabled={busy}
          onChange={e => choose(e.target.value as ReleaseLevel)}
        >
          {!level && (
            <option value="" disabled>
              请选择发布级别
            </option>
          )}
          {releaseLevels.map(key => (
            <option key={key} value={key}>
              {releaseText[key]} · {key}
            </option>
          ))}
        </Select>
      )}
      {recommended && (
        <p>
          <strong>集成验证建议 {recommended.level}</strong>　<span>{recommended.reason}</span>
        </p>
      )}
      {signals.length > 0 && (
        <details>
          <summary>
            <ChevronDown size={13} />
            查看 {signals.length} 条判断依据
          </summary>
          {signals.map((row, i) => (
            <div className="iw-release-signal" key={i}>
              <code>{row.level}</code>
              <div>
                <b>{row.source}</b>
                {row.bot ? ' · ' + row.bot : ''}
                <p>{row.reason}</p>
              </div>
            </div>
          ))}
        </details>
      )}
      <div className="iw-release-hint">
        {remote
          ? '本次只追加代码。如需调整级别，请在 GitHub 修改 PR 发布标签，再重新预览。'
          : 'GitHub 的发布标签优先。预计版本会显示在 PR 检查中。'}
      </div>
      {!!notes.length && (
        <div className="iw-caution">
          {notes.map(note => (
            <p key={note}>{note}</p>
          ))}
          {level && (
            <label>
              <input
                type="checkbox"
                aria-label="我已核对发布风险"
                checked={acknowledged}
                disabled={busy}
                onChange={e => acknowledge(e.target.checked)}
              />
              我已核对以上影响，确认按 {level} 提交
            </label>
          )}
        </div>
      )}
    </section>
  )
}

export function IssuePull({
  item,
  link,
  initial,
  close,
}: {
  item: Issue
  link: IssueLink
  initial: PullPreview
  close: () => void
}) {
  const { data, offline } = useDesk()
  const { confirm, summaries, toast } = useStudio()
  const task = useTask()
  const [preview, show] = useState(initial)
  const pull = link.pull
  const [title, setTitle] = useSession(
    (pull ? 'pr.update.' : 'pr.title.') + item.number,
    pull ? '' : item.title.slice(0, 180),
  )
  const [body, setBody] = useSession('pr.body.' + item.number)
  const [selection, setLevel] = useState<ReleaseLevel>()
  const [acknowledged, acknowledge] = useState(false)
  const level = preview.release.remote?.level ?? selection ?? preview.release.recommended?.level
  const notes = releaseWarnings(preview.release, level)
  const [warning, warn] = useState('')
  const n = item.number
  const viewer = data.viewer
  const flow = summaries.find(s => s.id === link.flow)
  const state = data.pending[n]
  const busy = !!state || task.busy
  const disabled =
    busy ||
    !viewer ||
    offline ||
    !!data.pending.sync ||
    !preview.files.length ||
    !level ||
    (!!notes.length && !acknowledged) ||
    !title.trim() ||
    (!pull && !body.trim()) ||
    !flow ||
    item.state === 'closed'
  const proposal = { title, body: pull ? '更新 PR' : body }
  async function send() {
    if (disabled || !viewer || !level) return
    const release = { level, acknowledged }
    const impact =
      '合并后发布「' +
      releaseText[level] +
      ' · ' +
      level +
      '」。GitHub 的发布标签优先。' +
      (notes.length ? '\n' + notes.join('\n') : '')
    try {
      checkPullText(proposal)
    } catch (e) {
      warn(issueError(e))
      return
    }
    if (
      !(await confirm(
        pull
          ? {
              title: '确认更新 PR #' + pull.number + '？',
              body:
                '将以 @' +
                viewer.login +
                ' 向 ' +
                preview.branch +
                ' 追加 ' +
                preview.files.length +
                ' 个文件的变更。\n\n提交说明「' +
                title +
                '」\n\n' +
                impact +
                '\n\n仅更新原 PR 的代码，保留原有标题、说明和审查记录。',
              ok: '确认更新 PR',
            }
          : {
              title: '推送分支并公开提交草稿 PR？',
              body:
                '将以 @' +
                viewer.login +
                ' 提交 ' +
                preview.files.length +
                ' 个文件的变更到 ' +
                repository +
                ' 的 ' +
                preview.branch +
                '，目标分支为 main。\n\n标题「' +
                title +
                '」\n\n' +
                impact +
                '\n\n请确认差异和说明中没有私密信息。合并后将关闭 #' +
                n +
                '。工作台不会自动合并。',
              ok: '确认推送并创建',
            },
      ))
    )
      return
    await task.run(async () => {
      if (pull)
        await issue({ op: 'update', number: n, viewerId: viewer.id, title, digest: preview.digest, release })
      else
        await issue({
          op: 'submit',
          number: n,
          viewerId: viewer.id,
          proposal,
          release,
          digest: preview.digest,
        })
      setLevel(undefined)
      setBody('')
      setTitle('')
      close()
      toast(pull ? '已更新 PR #' + pull.number : '已提交草稿 PR，等待在 GitHub 审查。')
    })
  }
  return (
    <Modal
      title={pull ? '更新 PR #' + pull.number + ' · Issue #' + n : '准备草稿 PR · #' + n}
      icon={GitPullRequest}
      sub={repository + ' · 仅提交下面核对的变更'}
      size="iw-pr-modal"
      onClose={() => {
        if (!busy) close()
      }}
      footer={
        <>
          <Button
            disabled={busy}
            onClick={() =>
              task.run(async () => {
                acknowledge(false)
                setLevel(undefined)
                show(await issue<PullPreview>({ op: 'preview', number: n }))
                warn('')
              })
            }
          >
            <RefreshCw size={14} />
            重新预览
          </Button>
          <span className="grow" />
          <Button disabled={busy} onClick={close}>
            返回
          </Button>
          <Button disabled={disabled} className="primary" onClick={send}>
            <GitPullRequest size={14} />
            {pull ? '推送更新' : '提交草稿 PR'}
          </Button>
        </>
      }
    >
      <div className="iw-actions iw-branch">
        <GitBranch size={15} />
        <code>{preview.branch}</code>
        <ArrowRight size={14} />
        <code>main</code>
        <span className="grow" />
        <span>{preview.files.length} 个文件</span>
      </div>
      {!preview.files.length ? (
        <div className="iw-empty-diff">
          <FileCode2 size={28} />
          <b>{pull ? '上次提交后没有新变更。' : '独立工程还没有可提交的变更。'}</b>
          <p>打开需求进行开发。若使用独立任务副本，先将改动合入该需求工程。</p>
        </div>
      ) : (
        <>
          {pull ? (
            <div className="iw-fields">
              <label>
                <span>提交说明</span>
                <input
                  aria-label="提交说明"
                  maxLength={180}
                  value={title}
                  placeholder="简述本次修订"
                  disabled={busy}
                  onChange={e => {
                    setTitle(e.target.value)
                    warn('')
                  }}
                />
              </label>
            </div>
          ) : (
            <>
              <DraftFields
                value={proposal}
                onChange={v => {
                  setTitle(v.title)
                  setBody(v.body)
                  warn('')
                }}
                pr
                disabled={busy}
              />
            </>
          )}
          <ReleasePanel
            review={preview.release}
            level={level}
            busy={busy}
            notes={notes}
            acknowledged={acknowledged}
            acknowledge={acknowledge}
            choose={next => {
              setLevel(next)
              acknowledge(false)
              warn('')
            }}
          />
          {pull ? (
            <p className="iw-note">
              下面是自 <code>{preview.base.slice(0, 10)}</code> 起的新变更，将追加到原分支。
            </p>
          ) : (
            <p className="iw-note">
              自动追加 <code>Closes #{n}</code>。本次提交会包含全部下列文件，包括未暂存和新增的文件。
            </p>
          )}
          <Changes key={preview.digest} preview={preview} />
        </>
      )}
      {state && <Busy label={state} />}
      <Alert>{warning || task.error}</Alert>
    </Modal>
  )
}
