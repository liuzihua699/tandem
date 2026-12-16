import { useMemo, useState } from 'react'
import { ArrowRight, FileCode2, GitBranch, GitPullRequest, RefreshCw } from 'lucide-react'
import { type Issue, type IssueLink, type PullPreview, checkPullText, repository } from '../shared/issues'
import { releaseLevels, releaseMarker } from '../shared/version'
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

const releaseText = {
  patch: '小改动 · 修复问题或优化现有功能',
  minor: '新能力 · 新增独立功能，兼容已有数据',
  major: '不兼容变更 · 需要迁移或改变已有用法',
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
  const [selection, setLevel] = useSession('pr.level.' + item.number, 'patch')
  const level = releaseLevels.find(l => l === selection) ?? 'patch'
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
    !title.trim() ||
    (!pull && !body.trim()) ||
    !flow ||
    item.state === 'closed'
  const proposal = { title, body: pull ? '更新 PR' : body }
  const incomplete = flow && (flow.done < flow.total || !flow.total)
  async function send() {
    if (disabled || !viewer) return
    const payload = pull ? proposal : { title, body: releaseMarker(level) + body.trim() }
    try {
      checkPullText(payload)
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
                '」\n\n仅更新原 PR 的代码，保留原有标题、说明和审查记录。',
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
                '」\n\n合并后自动发布「' +
                releaseText[level] +
                '」。GitHub 的发布标签优先。\n\n请确认差异和说明中没有私密信息。合并后将关闭 #' +
                n +
                '。工作台不会自动合并。',
              ok: '确认推送并创建',
            },
      ))
    )
      return
    await task.run(async () => {
      if (pull) await issue({ op: 'update', number: n, viewerId: viewer.id, title, digest: preview.digest })
      else
        await issue({
          op: 'submit',
          number: n,
          viewerId: viewer.id,
          proposal: payload,
          digest: preview.digest,
        })
      setLevel('')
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
              <div className="iw-fields">
                <label>
                  <span>合并后发布</span>
                  <Select
                    aria-label="合并后发布"
                    disabled={busy}
                    value={level}
                    onChange={e => setLevel(e.target.value)}
                  >
                    {Object.entries(releaseText).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </Select>
                </label>
                <span className="hint">
                  {{ patch: '1.9.0 → 1.9.1', minor: '1.9.0 → 1.10.0', major: '1.9.0 → 2.0.0' }[level]}
                  （示例）。GitHub 检查里会显示预计版本。
                </span>
              </div>
            </>
          )}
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
          {incomplete && (
            <p className="iw-caution">
              需求尚未全部完成（{flow.done}/{flow.total}）。推送不会改变节点进度。
            </p>
          )}
        </>
      )}
      {state && <Busy label={state} />}
      <Alert>{warning || task.error}</Alert>
    </Modal>
  )
}
