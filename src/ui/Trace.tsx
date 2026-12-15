import { useState, useEffect, useRef } from 'react'
import {
  Terminal,
  Command,
  Activity as Pulse,
  FilePenLine,
  AlertCircle,
  MessageSquare,
  Check,
  ChartNoAxesColumn,
  FileText,
  Cpu,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Download,
} from 'lucide-react'
import { names } from '../shared/types'
import type { RunInfo, Run, Trace, Preview, ChangedFile } from '../shared/types'
import { sandboxTools } from '../shared/mcp'
import { executor, isWrite, materialsFor, upstream } from '../shared/workflow'
import { matt } from '../shared/prompts'
import {
  useStudio,
  cn,
  Select,
  api,
  Button,
  Empty,
  IconButton,
  clock,
  when,
  CopyButton,
  Dependency,
  duration,
  Modal,
} from './ui'
import { draftKey } from './Inspector'

export const runStates = { success: '已结束', running: '运行中', cancelled: '已中断', error: '失败' }
type Props = { runs: RunInfo[]; active?: RunInfo }
function Header({ runs, active }: Props) {
  const { selected: s, select, tab } = useStudio()
  return active ? (
    <div className="run-switch">
      <Select aria-label="选择历史运行" value={active.id} onChange={e => select(s.id, tab, e.target.value)}>
        {runs.map((r, i) => (
          <option value={r.id} key={r.id}>
            第 {runs.length - i} 次 · {names[r.agent]} · {clock(r.start)} · {runStates[r.status]}
          </option>
        ))}
      </Select>
    </div>
  ) : null
}
function useRun(r?: RunInfo) {
  const [run, set] = useState<Run>()
  useEffect(() => {
    if (!r) {
      set(undefined)
      return
    }
    let alive = true,
      timer = 0
    function refresh() {
      void api<Run>({ cmd: 'runInfo', id: r!.id }).then(d => {
        if (alive) set(d)
      })
    }
    refresh()
    const off = window.tandem.listen(n => {
      if (n.kind === 'trace' && n.runId === r.id && !timer)
        timer = window.setTimeout(() => {
          timer = 0
          refresh()
        }, 145)
    })
    return () => {
      alive = false
      off()
      clearTimeout(timer)
    }
  }, [r?.id, r?.status])
  return run?.id === r?.id ? run : undefined
}
const icons = {
  tool: Terminal,
  output: MessageSquare,
  status: Pulse,
  warning: AlertCircle,
  error: AlertCircle,
  result: Check,
  usage: ChartNoAxesColumn,
  file: FilePenLine,
  session: Cpu,
  git: Command,
}
export function Activity({ runs, active }: Props) {
  const run = useRun(active)
  const { exportDoc, selected, changeTab, open } = useStudio()
  const list = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  useEffect(() => {
    if (!list.current) return
    if (pinned.current && active?.status === 'running') list.current.scrollTop = list.current.scrollHeight
  }, [run?.events.length])
  if (!active)
    return (
      <Empty icon={Pulse} title="还没有运行记录">
        <p>节点启动后，这里会记录 CLI 返回的命令、文件变更、消息和执行结果。</p>
        <Button onClick={() => changeTab('chat')}>查看对话</Button>
      </Empty>
    )
  return (
    <>
      <Header runs={runs} active={active} />
      <div
        className="trace-list"
        ref={list}
        onScroll={e => {
          const t = e.currentTarget
          pinned.current = t.scrollHeight - t.scrollTop - t.clientHeight < 60
        }}
      >
        <div className="trace-info">
          <b>
            {names[active.agent]} · {active.host || '连接中'}
          </b>
          <span>{active.end ? duration(active.start, active.end) : '运行中'}</span>
        </div>
        <div className="hint">
          {when(active.start)} {active.followUpOf ? ' · 自动排查' : ''}{' '}
          {active.bot ? ' · ' + active.bot.name : ''} {active.sourceName ? ' · ' + active.sourceName : ''}{' '}
          {active.model ? ' · ' + active.model : ''}
        </div>
        {run && run.events.some(e => e.kind === 'git' && e.files?.length) && <Files run={run} />}
        {active.command && (
          <details className="input-details">
            <summary>运行命令与标识</summary>
            <pre>
              {[
                active.command,
                active.version,
                active.session ? '会话 ' + active.session : '',
                '运行 ' + active.id,
              ]
                .filter(Boolean)
                .join('\n')}
            </pre>
          </details>
        )}
        <div className="timeline">
          {run?.events.map((e, i) => (
            <Event e={e} key={active.id + '-' + i} />
          ))}
        </div>
        {active.status === 'error' && (
          <Button onClick={() => open({ name: 'settings', tab: 'agents' })}>检查执行器配置</Button>
        )}
      </div>
      <div className="bottom-actions">
        <small className="grow">{run?.events.length || 0} 条动向</small>
        <Button className="small" onClick={() => exportDoc(selected.id, true)}>
          <Download size={14} />
          导出节点记录
        </Button>
      </div>
    </>
  )
}
function Files({ run }: { run: Run }) {
  const files = run.events.find(e => e.kind === 'git')!.files!
  const [file, setFile] = useState<{ f: ChangedFile; data: Preview }>()
  const [busy, setBusy] = useState(false)
  async function show(f: ChangedFile, index: number) {
    setBusy(true)
    try {
      setFile({ f, data: await api<Preview>({ cmd: 'inspectFile', id: run.id, index }) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="workspace-delta">
      <h4>运行期间有变化的文件 · {files.length}</h4>
      <p className="hint">Git 前后对比，可能包含同期的人工改动。点击查看当前差异。</p>
      {files.map((f, i) => (
        <button disabled={busy} title={f.path} className="row" key={f.path} onClick={() => show(f, i)}>
          <span
            className={cn(
              'badge',
              !f.after ? 'gray' : f.after.includes('D') ? 'red' : f.after.includes('M') ? 'blue' : 'green',
            )}
          >
            {f.after.trim() || '–'}
          </span>
          <span className="grow ellipsis">{f.path}</span>
          {f.before && <small>原有改动</small>}
          <ChevronRight size={14} />
        </button>
      ))}
      {file && (
        <Modal
          icon={FilePenLine}
          title={file.f.path}
          sub={file.data.title}
          onClose={() => setFile(undefined)}
          size="large article"
        >
          {file.data.changedAgain && <div className="warning-block">当前文件状态和运行结束时不同。</div>}
          <p className="hint">此处显示磁盘上的当前版本，包含本次执行前已有的工作区改动。内容仅在本机预览。</p>
          <div className="trace-block">
            <pre className="patch">
              {file.data.diff
                ? file.data.content.split('\n').map((line, i) => (
                    <span
                      key={i}
                      className={
                        line.startsWith('+')
                          ? 'plus'
                          : line.startsWith('-')
                            ? 'minus'
                            : line.startsWith('@@')
                              ? 'chunk'
                              : ''
                      }
                    >
                      {line + '\n'}
                    </span>
                  ))
                : file.data.content}
            </pre>
            <CopyButton text={file.data.content} />
          </div>
        </Modal>
      )}
    </div>
  )
}
function Event({ e }: { e: Trace }) {
  const Icon = icons[e.kind] || Pulse
  return (
    <details className={cn('trace-event', e.kind, !e.detail && 'leaf')}>
      <summary>
        <span>
          <Icon size={13} />
        </span>
        <b>{e.title}</b>
        <small>{clock(e.at)}</small>
        {e.detail ? <ChevronDown size={12} /> : null}
      </summary>
      {e.detail && (
        <div className="trace-block">
          <pre>{e.detail}</pre>
          <CopyButton text={e.detail} />
        </div>
      )}
    </details>
  )
}

export function Context({ runs, active }: Props) {
  const { flow: w, selected: s, open, exportDoc, settings } = useStudio()
  const run = useRun(active)
  const docs = materialsFor(w, s)
  const [preview, setPreview] = useState('')
  const [source, setSource] = useState(active ? 'sent' : 'preview')
  const agent = executor(w, s)
  const sandbox = s.bot?.sandbox ?? s.sandbox
  const environment = settings.sandboxes.find(b => b.id === sandbox)
  const model = s.bot?.model ?? s.model ?? (!sandbox && agent !== 'demo' && settings.agents[agent].model)
  useEffect(() => {
    let live = true
    void api<string>({
      cmd: 'prompt',
      flow: w.id,
      id: s.id,
      text: localStorage.getItem(draftKey(w.id, s.instanceId || s.id)) || '',
    }).then(v => {
      if (live) setPreview(v)
    })
    return () => {
      live = false
    }
  }, [w.id, w.updated, s.id])
  const input = source === 'sent' ? run?.prompt : preview
  return (
    <div className="context-content">
      <div className="section-name">
        <span>执行配置</span>
        <IconButton title="修改配置" onClick={() => open({ name: 'edit', id: s.id })}>
          <ArrowUpRight />
        </IconButton>
      </div>
      <dl className="meta-list">
        <dt>执行器</dt>
        <dd>
          {names[agent]}
          {model ? ' · ' + model : ''}
          {sandbox && ' · 沙箱 ' + (settings.sandboxes.find(b => b.id === sandbox)?.name ?? '不可用')}
        </dd>
        <dt>工作目录</dt>
        <dd>
          {active?.workspace ||
            (!w.demo && s.space
              ? '独立副本 · ' + s.ticket
              : s.extraRoot || w.root || '本地演练 · 不操作文件')}
          {!w.demo && s.space && (!active?.workspace || active.workspace.includes(s.space)) && (
            <button className="inline-link" onClick={() => api({ cmd: 'openSpace', flow: w.id, id: s.id })}>
              打开副本
              <ArrowUpRight size={13} />
            </button>
          )}
        </dd>
        <dt>权限</dt>
        <dd>
          {w.demo
            ? '固定演练'
            : agent === 'dsh'
              ? 'DSH 权限预设 · ' + (isWrite(s) ? 'workspace-write' : 'read-only')
              : isWrite(s)
                ? '项目内开发'
                : s.kind === 'verify' && agent === 'claude'
                  ? '只读工具 · 不能运行命令'
                  : '只读'}
        </dd>
        {sandbox && (
          <>
            <dt>沙箱技能</dt>
            <dd>
              {[...(environment?.skills ?? []), ...(environment?.localSkills ?? []).map(k => k.name)].join(
                '、',
              ) || '未注入技能'}
            </dd>
            <dt>托管 MCP</dt>
            <dd>{sandboxTools(environment).join('、') || '无'}</dd>
          </>
        )}
        {!sandbox && s.skill && (
          <>
            <dt>Matt</dt>
            <dd>
              <button className="inline-link" onClick={() => open({ name: 'skills', skill: s.skill })}>
                {s.skill}
                <ArrowUpRight size={13} />
              </button>
              <p className="hint">{matt[s.skill]}</p>
            </dd>
          </>
        )}
        {w.signed && upstream(w, s, true).some(n => n.kind === 'sign') && (
          <>
            <dt>Spec</dt>
            <dd>已签署 · v{w.steps.find(n => n.id === 'spec')?.revisions.length}</dd>
          </>
        )}
      </dl>
      <div className="section-name">
        前置节点 · {s.deps.length}
        <button className="inline-link" onClick={() => open({ name: 'depend', id: s.id })}>
          管理依赖
        </button>
      </div>
      {s.deps.length ? (
        s.deps.map(id => <Dependency key={id} id={id} />)
      ) : (
        <p className="hint">{s.kind === 'read' ? '独立研读资料，未包含产品会议笔记。' : '无前置依赖。'}</p>
      )}
      {docs.length > 0 && (
        <>
          <div className="section-name">需求资料 · {docs.length}</div>
          {docs.map(m => (
            <button key={m.id} className="ref-row" onClick={() => open({ name: 'article', id: m.id })}>
              <FileText size={15} />
              <span className="ellipsis grow">{m.name}</span>
              <ArrowUpRight size={14} />
            </button>
          ))}
        </>
      )}
      <div className="section-name">
        完整输入 <span className="hint">{input?.length.toLocaleString() || 0} 字符</span>
      </div>
      {active && (
        <div className="sub-tabs">
          <button className={source === 'sent' ? 'on' : ''} onClick={() => setSource('sent')}>
            {w.demo ? '演练输入' : '实际发送'}
          </button>
          <button className={source === 'preview' ? 'on' : ''} onClick={() => setSource('preview')}>
            下次预览
          </button>
        </div>
      )}
      {source === 'sent' && active && <Header runs={runs} active={active} />}
      <p className="hint">
        {source === 'sent'
          ? '该次运行的原始输入快照，含技能、资料和对话。'
          : '根据当前资料与输入框草稿生成，尚未发送。'}
      </p>
      {input && (
        <div className="trace-block">
          <pre>{input}</pre>
          <CopyButton text={input} />
        </div>
      )}
      <Button onClick={() => exportDoc(s.id, true)}>
        <Download size={14} />
        导出完整记录
      </Button>
    </div>
  )
}
