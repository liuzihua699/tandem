import { useState } from 'react'
import {
  ArrowRight,
  CircleCheck,
  CircleHelp,
  ClipboardCheck,
  LockKeyhole,
  Search,
  ChevronDown,
  Clock3,
} from 'lucide-react'
import { pendingReason, releaseChecks, waitingLabel, isExecution } from '../shared/resolution'
import { consultationRequest, needsVerdict } from '../shared/workflow'
import type { Step } from '../shared/types'
import { Button, cn, useStudio } from './ui'

type Policy = { autoResolve: boolean; autoConsult: boolean }
export function ResolutionPolicy({ value, onChange }: { value: Policy; onChange: (v: Policy) => void }) {
  return (
    <div className="resolution-policy">
      <label>
        <input
          type="checkbox"
          checked={value.autoResolve}
          onChange={e =>
            onChange({
              autoResolve: e.target.checked,
              autoConsult: e.target.checked && value.autoConsult,
            })
          }
        />
        <span>
          让 Bot 自动排查技术问题
          <small>启动任务后，遇到可继续排查的问题，原 Bot 最多追加 1 轮，计入用量。</small>
        </span>
      </label>
      {value.autoResolve && (
        <label>
          <input
            type="checkbox"
            checked={value.autoConsult}
            onChange={e =>
              onChange({
                autoResolve: true,
                autoConsult: e.target.checked,
              })
            }
          />
          <span>
            允许只读询问上游 Bot
            <small>
              缺少依据时，可另发 1 个简短问题给已完成的上游 Bot，单独计入用量。不会转发对话或修改上游。
            </small>
          </span>
        </label>
      )}
    </div>
  )
}

export function ResolutionCard({ step, fill }: { step: Step; fill?: (text?: string) => void }) {
  const { select, exec, runs, flow: w } = useStudio()
  const [busy, setBusy] = useState(false)
  if (step.status !== 'waiting' || !needsVerdict(step) || !isExecution(step)) return null
  const reason = pendingReason(step)
  const kind = reason?.kind
  const decision = kind === 'business'
  const permission = kind === 'permission'
  const upstream = kind === 'upstream'
  const request = consultationRequest(w, step)
  const current = step.revisions.at(-1)
  const retried = current && runs.some(r => r.id === current.runId && r.followUpOf)
  const Icon = decision ? CircleHelp : permission ? LockKeyhole : kind === 'environment' ? Clock3 : Search
  async function retry() {
    if (busy) return
    setBusy(true)
    try {
      if (request) {
        await exec(step.id, '', request.revision)
        return
      }
      await exec(
        step.id,
        '请先查证上一个问题，暂不采纳建议，也没有新增授权。请在原节点的权限和验收范围内继续排查。先核对上游依据、实际调用路径和已有测试。能修复的请修复并复测，把仅上线前才能确认的事项记入核验清单。未完成的功能不可标为通过。',
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <section
      className={cn('resolution-card', (decision || permission) && 'human-action')}
      aria-label="当前处理建议"
    >
      <header>
        <Icon size={16} />
        <b>{waitingLabel(step)}</b>
        {retried && <small>已自动排查 1 次</small>}
      </header>
      <strong>{reason?.summary ?? step.proofIssue ?? '这次执行还未通过，尚未区分需要谁处理。'}</strong>
      {reason ? (
        <dl>
          <dt>影响</dt>
          <dd>{reason.impact}</dd>
          <dt>建议</dt>
          <dd>{reason.next}</dd>
        </dl>
      ) : (
        <p>可以让 Bot 先检查已有代码和测试，再说明卡在哪里。</p>
      )}
      {permission && <p>请先核实权限范围。发送消息不会更改工具权限。</p>}
      <div className="resolution-actions">
        {fill && decision && reason ? (
          <>
            <Button
              className="primary small"
              onClick={() => fill('我的业务选择是「' + reason.next + '」。请在现有权限内继续。')}
            >
              填入建议
            </Button>
            <Button className="small" onClick={() => fill()}>
              自己回答
            </Button>
            <Button
              className="small subtle"
              disabled={busy || !!w.archivedAt}
              onClick={retry}
              title="如果问题能查证，让 Bot 接手。不会采纳上面的建议或增加权限。"
            >
              让 Bot 查证
            </Button>
          </>
        ) : !fill || permission ? (
          <Button className="soft small" onClick={() => (fill ? fill() : select(step.id, 'chat'))}>
            {decision ? '去回答' : permission ? '补充说明' : '去对话处理'} <ArrowRight size={13} />
          </Button>
        ) : (
          <Button className="soft small" disabled={busy || !!w.archivedAt} onClick={retry}>
            {request ? '询问上游并继续' : kind === 'environment' ? '重新验证' : '让 Bot 继续排查'}
          </Button>
        )}
        {upstream && (
          <Button className="small" onClick={() => select(step.id, 'collab')}>
            查看协作
          </Button>
        )}
        {fill && !decision && (
          <Button className="small subtle" onClick={() => select(step.id, 'output')}>
            查看依据
          </Button>
        )}
      </div>
    </section>
  )
}

type Check = ReturnType<typeof releaseChecks>[number]
function ReleaseItem({ item, links }: { item: Check; links: boolean }) {
  const { act, focus, flow } = useStudio()
  const [editing, edit] = useState(false)
  const [note, type] = useState('')
  const [busy, wait] = useState(false)
  async function save(value: string | null) {
    if (busy) return
    wait(true)
    try {
      await act({ type: 'releaseCheck', key: item.key, note: value })
      type('')
      edit(false)
    } finally {
      wait(false)
    }
  }
  return (
    <li className={cn('release-item', item.verified && 'verified')}>
      <div>
        {item.verified ? <CircleCheck size={15} /> : <Clock3 size={15} />}
        <strong>{item.text}</strong>
      </div>
      {item.verified && <p>{item.verified.note}</p>}
      <footer>
        {links && (
          <button className="ellipsis" title={item.step.title} onClick={() => focus(item.step.id)}>
            {item.step.ticket && item.step.ticket + ' · '}
            {item.step.title}
          </button>
        )}
        <span className="grow" />
        <small>{item.verified ? '已核验' : '待核验'}</small>
        {!flow.archivedAt && !editing && (
          <button disabled={busy} onClick={() => (item.verified ? save(null) : edit(true))}>
            {item.verified ? '撤销核验' : '记录结果'}
          </button>
        )}
      </footer>
      {editing && (
        <div className="release-editor">
          <input
            aria-label="核验依据"
            autoFocus
            value={note}
            maxLength={400}
            placeholder="已在哪个环境验证，结果如何？"
            onChange={e => type(e.target.value)}
          />
          <div className="row">
            <Button className="small subtle" disabled={busy} onClick={() => edit(false)}>
              取消
            </Button>
            <Button
              className="small primary"
              disabled={!note.trim() || busy}
              onClick={() => save(note.trim())}
            >
              确认已核验
            </Button>
          </div>
        </div>
      )}
    </li>
  )
}

export function ReleaseList({ steps, expanded = false }: { steps?: Step[]; expanded?: boolean }) {
  const { flow: w } = useStudio()
  const items = releaseChecks(w, steps)
  if (!items.length) return null
  const pending = items.filter(i => !i.verified).length
  return (
    <details className="release-list" open={expanded || undefined}>
      <summary>
        <ClipboardCheck size={16} />
        <b>上线前核验</b>
        <span className="grow" />
        <small>{pending ? pending + ' 项待核验' : '已核验 ' + items.length + ' 项'}</small>
        <ChevronDown size={14} />
      </summary>
      <p>单独记录目标环境的检查结果。通过本地验收后，这些事项仍需在上线前核实。</p>
      <ul>
        {items.map(item => (
          <ReleaseItem key={item.key} item={item} links={!steps} />
        ))}
      </ul>
    </details>
  )
}
