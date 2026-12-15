import { workLabel } from '../shared/task-graph'
import { waitingLabel } from '../shared/resolution'
import { createContext, useContext, useEffect, useState, useRef } from 'react'
import type { ReactNode, ButtonHTMLAttributes } from 'react'
import {
  CircleCheck,
  Clock3,
  LoaderCircle,
  LockKeyhole,
  AlertCircle,
  MessageCircle,
  PenLine,
  CircleDashed,
  PauseCircle,
  NotebookPen,
  BookOpenText,
  MessagesSquare,
  FileText,
  GitFork,
  ShieldCheck,
  PackageCheck,
  ScanSearch,
  SquareCode,
  TestTubeDiagonal,
  Asterisk,
  Box,
  Orbit,
  Pi,
  Sparkles,
  UserRound,
  Bot,
  Layers3,
  ChevronDown,
  X,
  Check,
  Copy,
  ArrowRightLeft,
  ChevronRight,
  ClipboardCheck,
  ArrowRight,
  Boxes,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type {
  Action,
  Blueprint,
  Agent,
  Desktop,
  Kind,
  Phase,
  Request,
  Runner,
  Skill,
  Snapshot,
  Step,
  Workflow,
  ChatInput,
} from '../shared/types'
import { botOf, botOwner } from '../shared/bots'
import {
  blockers,
  displayText,
  executor,
  isManual,
  node,
  workState,
  step,
  needsVerdict,
} from '../shared/workflow'
declare global {
  interface Window {
    tandem: Desktop
  }
}

export const api = <T,>(req: Request) => window.tandem.invoke<T>(req)
export const time = (n: number) =>
  new Date(n).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
export const clock = (n: number) => new Date(n).toLocaleTimeString('zh-CN', { hour12: false })
export const when = (n: number) =>
  new Date(n).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
export const duration = (a: number, b = Date.now()) => {
  const t = Math.max(0, Math.round((b - a) / 1000))
  return t < 60 ? t + ' 秒' : Math.floor(t / 60) + ' 分 ' + (t % 60) + ' 秒'
}
export const chars = (s: string) => s.length.toLocaleString() + ' 字符'
export const cn = (...names: unknown[]) => names.filter(Boolean).join(' ')
export const STEP: Record<Kind, { icon: LucideIcon; tone: string; role: string }> = {
  manual: { icon: UserRound, tone: 'orange', role: '由你记录和确认结果' },
  repository: { icon: SquareCode, tone: 'violet', role: '只读分析这个仓库的实现与影响' },
  document: { icon: FileText, tone: 'blue', role: '按已确认的范围生成独立文档' },
  read: { icon: BookOpenText, tone: 'blue', role: '梳理需求、假设和疑点' },
  meeting: { icon: NotebookPen, tone: 'orange', role: '记录产品讨论与业务规则' },
  ask: { icon: MessagesSquare, tone: 'green', role: '逐条确认业务规则' },
  challenge: { icon: ArrowRightLeft, tone: 'violet', role: '用场景检验 AI 的理解' },
  spec: { icon: FileText, tone: 'blue', role: '汇总共识与验收条件' },
  sign: { icon: ClipboardCheck, tone: 'orange', role: '由你确认本次开发范围' },
  plan: { icon: GitFork, tone: 'violet', role: '从 Spec 动态生成任务与依赖' },
  test: { icon: TestTubeDiagonal, tone: 'orange', role: '用失败测试定义行为' },
  build: { icon: SquareCode, tone: 'blue', role: '按任务实现并运行测试' },
  review: { icon: ScanSearch, tone: 'violet', role: '检查实现与项目规范' },
  verify: { icon: ShieldCheck, tone: 'green', role: '检查整体验收场景' },
  accept: { icon: PackageCheck, tone: 'orange', role: '逐条验收并签收' },
  custom: { icon: Boxes, tone: 'blue', role: '自定义步骤' },
}
export function nextStep(w: Workflow) {
  return workState(w).current || step('', '添加第一个节点', 'custom', 0, [])
}
export function state(w: Workflow, s: Step) {
  const waiting = { label: '待确认', color: 'orange', icon: Clock3 }
  if (s.status === 'done') return { label: '已完成', color: 'green', icon: CircleCheck }
  if (s.status === 'running') return { label: '运行中', color: 'blue', icon: LoaderCircle }
  if (s.status === 'error') return { label: '失败', color: 'red', icon: AlertCircle }
  if (s.status === 'cancelled') return { label: '已中断', color: 'gray', icon: PauseCircle }
  if (blockers(w, s).length)
    return { label: s.stale ? '待重跑' : '等待前置', color: 'gray', icon: LockKeyhole }
  if (s.feedback) return { label: '待修改', color: 'orange', icon: PenLine }
  if (s.merge) return { label: '待合入', color: 'orange', icon: GitFork }
  if (s.kind === 'manual' || s.kind === 'meeting') return { label: '待记录', color: 'orange', icon: PenLine }
  if (s.kind === 'accept') return { label: '待验收', color: 'orange', icon: ClipboardCheck }
  if (s.kind === 'sign') return waiting
  if (s.kind === 'challenge' && s.status === 'idle')
    return { label: '等你反问', color: 'orange', icon: MessageCircle }
  if (s.status === 'waiting') {
    if (s.kind === 'ask' && s.messages.slice(s.startIndex).filter(m => m.role === 'ai').length === 1)
      return { label: '等待回答', color: 'orange', icon: MessageCircle }
    if (needsVerdict(s)) return { label: waitingLabel(s), color: 'orange', icon: AlertCircle }
    return waiting
  }
  return { label: '就绪', color: 'blue', icon: CircleDashed }
}
export type Page = 'delivery' | 'canvas' | 'documents' | 'runs' | 'outputs' | 'list'
export type Tab = 'task' | 'collab' | 'chat' | 'events' | 'context' | 'output'
export type PhaseFilter = Phase | 'all'
export type Overlay =
  | { name: 'designer'; id: string; graph: Blueprint }
  | { name: 'new'; template?: string }
  | { name: 'documents'; confirmId?: string }
  | {
      name: 'settings'
      tab?: 'agents' | 'desktop' | 'profiles' | 'bots' | 'sandboxes' | 'sources' | 'personas'
      agent?: Agent
      sandbox?: string
      pickSource?: (v: import('../shared/types').ModelSource) => void
    }
  | { name: 'skills'; skill?: Skill }
  | {
      name:
        | 'templates'
        | 'saveTemplate'
        | 'stages'
        | 'handoff'
        | 'resources'
        | 'projects'
        | 'project'
        | 'search'
        | 'help'
        | 'material'
        | 'preview'
        | 'plan'
        | 'add'
        | 'edit'
        | 'assign'
        | 'depend'
        | 'feedback'
        | 'article'
      id?: string
      from?: string
      phase?: number
    }
export type Confirmation = { title: string; body: string; ok?: string; danger?: boolean }
export type State = Snapshot & {
  flow: Workflow
  surface: 'home' | 'flow' | 'chat' | 'compose' | 'archive' | 'designer' | 'issues'
  showIssues: (number?: number) => void
  showArchive: () => void
  archive: (id: string) => Promise<void>
  restore: (id: string, navigate?: boolean) => Promise<void>
  home: () => void
  newChat: (value?: ChatInput) => void
  selected: Step
  phase: PhaseFilter
  page: Page
  tab: Tab
  wide: boolean
  panel: boolean
  runId?: string
  select: (id: string, tab?: Tab, runId?: string) => void
  focus: (id: string) => void
  changePage: (page: Page) => void
  changeTab: (tab: Tab) => void
  changePhase: (phase: PhaseFilter) => void
  setWide: (flag: boolean) => void
  setPanel: (flag: boolean) => void
  open: (mode: Overlay | null) => void
  toast: (text: string, error?: boolean) => void
  confirm: (c: Confirmation) => Promise<boolean>
  sync: (id?: string, pick?: boolean) => Promise<void>
  act: (op: Action) => Promise<Workflow>
  advance: (w: Workflow, from: string, to?: string) => void
  exec: (id: string, text: string, consultRevision?: string) => Promise<string>
  exportDoc: (id?: string, history?: boolean) => Promise<void>
}
export const Studio = createContext<State>(null!)
export const useStudio = () => useContext(Studio)
export function Button({ className, children, ...p }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={cn('btn', className)} {...p}>
      {children}
    </button>
  )
}
export function IconButton({
  title,
  children,
  className,
  ...p
}: ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  return (
    <button type="button" aria-label={title} title={title} className={cn('icbtn', className)} {...p}>
      {children}
    </button>
  )
}
export function StateTag({ s, w, plain = false }: { s: Step; w: Workflow; plain?: boolean }) {
  const status = state(w, s)
  return (
    <span className={cn('state', status.color, plain && 'plain')}>
      <status.icon size={13} className={s.status === 'running' ? 'spin' : ''} />
      {status.label}
    </span>
  )
}
export function Glyph({ s, size = '' }: { s: Step; size?: string }) {
  const { icon: Icon, tone } = STEP[s.kind]
  return (
    <span className={cn('glyph', tone, size)}>
      <Icon size={size === 'sm' ? 16 : size === 'lg' ? 22 : 19} />
    </span>
  )
}
const agentSymbols: Record<Runner | 'user', LucideIcon> = {
  codex: SquareCode,
  claude: Asterisk,
  pi: Pi,
  dsh: Layers3,
  gemini: Sparkles,
  opencode: Box,
  qwen: Orbit,
  copilot: Bot,
  user: UserRound,
  demo: Bot,
}
export function AgentIcon({ agent, size = 16 }: { agent: Runner | 'user'; size?: number }) {
  const Icon = agentSymbols[agent]
  return <Icon size={size} className={'ag-' + agent} aria-hidden="true" />
}
export function Owner({ s, w }: { s: Step; w: Workflow }) {
  const a = w.demo && s.agent ? s.agent : executor(w, s)
  return (
    <span className="owner" title={isManual(s) ? '人工处理' : botOwner(w, s)}>
      <AgentIcon agent={isManual(s) ? 'user' : a} size={14} />
      {isManual(s) ? '我' : botOf(s).name}
    </span>
  )
}
export function CopyButton({ text }: { text: string }) {
  const [done, set] = useState(false)
  return (
    <IconButton
      className="copy"
      title={done ? '已复制' : '复制'}
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        set(true)
        setTimeout(() => set(false), 1400)
      }}
    >
      {done ? <Check size={14} /> : <Copy size={14} />}
    </IconButton>
  )
}
export function Markdown({ text, document = false }: { text: string; document?: boolean }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ children, href }) => (
            <span className="link" title={href}>
              {children}
            </span>
          ),
          img: ({ alt }) => <small>{alt || '图片'}</small>,
          pre: ({ children }) => <pre>{children}</pre>,
        }}
      >
        {document ? text : displayText(text)}
      </ReactMarkdown>
    </div>
  )
}
export function Empty({
  icon: Icon = Layers3,
  title,
  children,
}: {
  icon?: LucideIcon
  title: string
  children?: ReactNode
}) {
  return (
    <div className="empty">
      <span>
        <Icon size={25} />
      </span>
      <h3>{title}</h3>
      {children}
    </div>
  )
}
export function Modal({
  title,
  sub,
  children,
  footer,
  onClose,
  size = '',
  icon: Icon,
}: {
  title: string
  sub?: string
  children: ReactNode
  footer?: ReactNode
  onClose: () => void
  size?: string
  icon?: LucideIcon
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      className={cn('modal', size)}
      ref={ref}
      aria-label={title}
      onCancel={e => {
        e.preventDefault()
        onClose()
      }}
      onClick={e => {
        if (e.target !== ref.current) return
        const rect = ref.current.getBoundingClientRect()
        if (
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom
        )
          onClose()
      }}
    >
      <header>
        {Icon && (
          <span className="glyph green">
            <Icon size={18} />
          </span>
        )}
        <div className="grow">
          <h2>{title}</h2>
          {sub && <p>{sub}</p>}
        </div>
        <IconButton title="关闭" onClick={onClose}>
          <X size={18} />
        </IconButton>
      </header>
      <div className="modal-body">{children}</div>
      {footer && <footer>{footer}</footer>}
    </dialog>
  )
}
export function Select({ className, children, ...p }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={cn('select', className)}>
      <select {...p}>{children}</select>
      <ChevronDown size={14} />
    </span>
  )
}
export function Dependency({ id }: { id: string }) {
  const { flow: w, focus } = useStudio()
  const d = node(w, id)
  return (
    <button className="ref-row" onClick={() => focus(id)}>
      <Glyph s={d} size="sm" />
      <span className="grow ellipsis">{workLabel(w, d)}</span>
      <StateTag w={w} s={d} plain />
      <ChevronRight size={15} />
    </button>
  )
}
export function FooterNext({ label, run, disabled }: { label: string; run: () => void; disabled?: boolean }) {
  return (
    <Button disabled={disabled} className="primary fill" onClick={run}>
      {label}
      <ArrowRight size={16} />
    </Button>
  )
}
