import { createContext, useContext, useState, useRef, type ReactNode } from 'react'
import {
  AlertTriangle,
  Check,
  CircleDot,
  GitPullRequest,
  LoaderCircle,
  LockKeyhole,
  MessagesSquare,
  PanelsTopLeft,
  Square,
} from 'lucide-react'
import { api, cn, Button } from './ui'
import { type DeskView, type IssueAction, type Proposal } from '../shared/issues'

export type Thread = DeskView['discussions'][number]
export const issue = <T,>(action: IssueAction) => api<T>({ cmd: 'issues', action })
export const issueError = (e: unknown) => (e instanceof Error ? e.message : String(e))
export const DeskContext = createContext<{
  data: DeskView
  select: (key: string) => void
  refresh: () => Promise<void>
  synchronize: () => Promise<void>
  offline: boolean
}>(null!)
export const useDesk = () => useContext(DeskContext)
export function useTask() {
  const guard = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { refresh } = useDesk()
  async function run(work: () => Promise<unknown>) {
    if (guard.current) return
    guard.current = true
    setError('')
    setBusy(true)
    try {
      await work()
    } catch (e) {
      setError(issueError(e))
    } finally {
      guard.current = false
      setBusy(false)
      await refresh()
    }
  }
  return { run, busy, error, clear: () => setError('') }
}
export function Alert({ children }: { children: ReactNode }) {
  return children ? (
    <div role="alert" className="iw-alert">
      <AlertTriangle size={15} />
      <div>{children}</div>
    </div>
  ) : null
}
export function Busy({ label, stop }: { label: string; stop?: string }) {
  return (
    <div role="status" className="iw-busy">
      <LoaderCircle size={15} className="spin" />
      {label}…
      {stop && (
        <Button className="small" onClick={() => issue({ op: 'stop', key: stop })}>
          <Square size={11} />
          停止
        </Button>
      )}
    </div>
  )
}
export function Milestones({ step, done = false }: { step: number; done?: boolean }) {
  return (
    <ol className="iw-progress" aria-label="迭代进度">
      {(
        [
          ['讨论', MessagesSquare],
          ['Issue', CircleDot],
          ['需求', PanelsTopLeft],
          ['PR', GitPullRequest],
        ] as const
      ).map(([name, Icon], i) => (
        <li
          key={name}
          className={cn((step > i || done) && 'finished', step === i && !done && 'current')}
          aria-current={step === i && !done ? 'step' : undefined}
        >
          {step > i || done ? <Check size={14} /> : <Icon size={14} />}
          {name}
        </li>
      ))}
    </ol>
  )
}
export function PrivateHint() {
  return (
    <span
      className="iw-private"
      title="通过所选 Bot 的模型服务处理对话，聊天记录保存在本机。只将你核对过的提案发布至 GitHub。"
    >
      <LockKeyhole size={12} />
      讨论不发布到 GitHub
    </span>
  )
}
export function DraftFields({
  value,
  onChange,
  pr,
  disabled,
}: {
  value: Proposal
  onChange: (value: Proposal) => void
  pr?: boolean
  disabled?: boolean
}) {
  const title = pr ? 'PR 标题' : 'Issue 标题',
    body = pr ? 'PR 说明' : 'Issue 正文'
  return (
    <div className="iw-fields">
      <label>
        <span>
          {title}
          <small>{value.title.length} / 180</small>
        </span>
        <input
          aria-label={title}
          disabled={disabled}
          maxLength={180}
          value={value.title}
          onChange={e => onChange({ ...value, title: e.target.value })}
        />
      </label>
      <label>
        <span>
          {body}
          <small>Markdown · {value.body.length.toLocaleString()} / 24,000</small>
        </span>
        <textarea
          rows={pr ? 3 : 10}
          aria-label={body}
          disabled={disabled}
          value={value.body}
          maxLength={24000}
          placeholder={pr ? '本次改动和验证结果，请如实填写' : '说明场景、边界和验收条件'}
          onChange={e => onChange({ ...value, body: e.target.value })}
        />
      </label>
    </div>
  )
}
export function useSession(key: string, initial = '') {
  const k = 'tandem.issues.' + key
  const [text, set] = useState(() => sessionStorage.getItem(k) ?? initial)
  function save(value: string) {
    if (value) sessionStorage.setItem(k, value)
    else sessionStorage.removeItem(k)
    set(value)
  }
  return [text, save] as const
}
