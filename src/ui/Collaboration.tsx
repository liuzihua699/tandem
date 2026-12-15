import { revisionText } from '../shared/resolution'
import { useEffect, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  Boxes,
  CheckCircle2,
  FileInput,
  FilePlus,
  Files,
  Inbox,
  MessageCircleMore,
  RefreshCw,
  Send,
  Square,
  Workflow as FlowIcon,
} from 'lucide-react'
import { names, phases } from '../shared/types'
import type { Step, DeliveryPreview } from '../shared/types'
import { executor, latest, output, stagesOf, materialsFor } from '../shared/workflow'
import {
  api,
  Button,
  cn,
  Empty,
  IconButton,
  Modal,
  Select,
  useStudio,
  when,
  chars,
  Markdown,
  AgentIcon,
  StateTag,
  CopyButton,
} from './ui'
import { draftKey, useDraft } from './Inspector'
import { botOf } from '../shared/bots'

export function Handoff({ step: s }: { step: Step }) {
  const { flow: w, summaries, open, toast, sync } = useStudio()
  const [dest, choose] = useState(w.id)
  const [phase, setPhase] = useState<number>(s.phase + 1 < stagesOf(w).length ? s.phase + 1 : -1)
  const [info, setInfo] = useState<DeliveryPreview>()
  const [err, failed] = useState('')
  const [busy, wait] = useState(false)
  const target = summaries.find(f => f.id === dest)
  const labels = target?.stages ?? phases
  const r = latest(s)
  const request = {
    cmd: 'deliver' as const,
    flow: w.id,
    id: s.id,
    revision: r?.id || '',
    target: dest,
    phase,
  }
  useEffect(() => {
    let skip = false
    setInfo(undefined)
    failed('')
    if (phase >= 0)
      void api<DeliveryPreview>({ ...request, preview: true }).then(
        i => {
          if (!skip) setInfo(i)
        },
        e => {
          if (!skip) failed(e.message)
        },
      )
    return () => {
      skip = true
    }
  }, [phase, dest, s.id, r?.id, target?.updated])
  async function send() {
    if (!info || busy) return
    wait(true)
    try {
      await api({ ...request, expected: info.updated })
      await sync()
      open(null)
      toast('已交付 v' + s.revisions.length + ' 至「' + target?.name + ' / ' + labels[phase] + '」')
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title="交付产物"
      icon={Send}
      sub="对方收到已确认版本的文本快照，后续改稿不会自动覆盖它。"
      onClose={() => open(null)}
      footer={
        <>
          <Button onClick={() => open(null)}>取消</Button>
          <Button className="primary" onClick={send} disabled={!info || busy}>
            {info?.replaces ? '更新交付' : '确认交付'}
            <ArrowRight size={14} />
          </Button>
        </>
      }
    >
      <div className="form">
        <div className="delivery-item">
          <span className="glyph green">
            <CheckCircle2 size={18} />
          </span>
          <div className="grow">
            <b>
              {s.title} · v{s.revisions.length}
            </b>
            <p>
              {w.name} / {stagesOf(w)[s.phase]} · {chars(output(s))}
            </p>
          </div>
        </div>
        <div className="field-grid">
          <label>
            接收工作流
            <Select
              aria-label="接收工作流"
              value={dest}
              onChange={e => {
                setInfo(undefined)
                choose(e.target.value)
                setPhase(-1)
              }}
            >
              {summaries.map(t => (
                <option key={t.id} value={t.id}>
                  {t.id === w.id ? '当前 · ' : ''}
                  {t.name}
                </option>
              ))}
            </Select>
          </label>
          <label>
            接收阶段
            <Select
              aria-label="接收阶段"
              value={phase}
              onChange={e => {
                setInfo(undefined)
                setPhase(Number(e.target.value))
              }}
            >
              <option value={-1} disabled>
                请选择阶段
              </option>
              {labels.map((v, i) => (
                <option key={i} value={i} disabled={w.id === dest && s.phase === i}>
                  {v}
                </option>
              ))}
            </Select>
          </label>
        </div>
        {err ? (
          <div className="warning-block">{err}</div>
        ) : (
          info && (
            <div className={info.impacted || info.replaces ? 'warning-block' : 'decision'}>
              <Inbox size={17} />
              <div>
                <b>作为「{info.stage}」的阶段资料</b>
                <p>
                  {info.replaces ? '将替换已交付的 v' + info.replaces + '。' : ''}
                  {info.receivers} 个节点可读取。
                  {info.impacted
                    ? info.impacted + ' 个已有进展的相关节点将需要重跑，历史记录保留。'
                    : '接收后不会自动运行。'}
                </p>
              </div>
            </div>
          )
        )}
        <details className="input-details">
          <summary>预览交付正文</summary>
          <pre>{r && !s.stale ? revisionText(r, 'handoff') : ''}</pre>
        </details>
        <p className="hint">只在本机工作流间复制产物和来源信息。运行接收节点时，其执行器可读取交付正文。</p>
      </div>
    </Modal>
  )
}
export function Resources({ initial }: { initial?: number }) {
  const { flow: w, open, phase, focus, select, changePhase } = useStudio()
  const stages = stagesOf(w)
  const [i, set] = useState(initial ?? (phase === 'all' ? 0 : phase))
  const local = w.materials.filter(m => m.phase === i)
  const steps = w.steps.filter(n => n.phase === i)
  const results = steps.filter(n => latest(n))
  const outgoing = (w.sent ?? [])
    .filter(d => steps.some(n => n.id === d.step) || stages[i] === d.stage)
    .reverse()
  return (
    <Modal
      title="阶段资料与交付"
      sub="按阶段查看输入、节点产物和交付去向。跨流程交付需要你确认版本与目标。"
      icon={Files}
      size="large stage-resources"
      onClose={() => open(null)}
      footer={
        <>
          <Button className="subtle" onClick={() => open({ name: 'stages' })}>
            编排阶段
          </Button>
          <span className="grow" />
          <Button
            onClick={() => {
              open(null)
              changePhase(i)
            }}
          >
            <FlowIcon size={14} />
            打开阶段画布
          </Button>
          <Button className="primary" onClick={() => open({ name: 'material', phase: i })}>
            <FilePlus size={15} />
            添加阶段资料
          </Button>
        </>
      }
    >
      <div className="split">
        <aside className="choice-list">
          <h4>
            流程阶段<small>{stages.length}</small>
          </h4>
          {stages.map((n, index) => (
            <button key={index} className={cn('choice', index === i && 'picked')} onClick={() => set(index)}>
              <b>{String(index + 1).padStart(2, '0')}</b>
              <span className="ellipsis grow">{n}</span>
            </button>
          ))}
        </aside>
        <div className="choice-detail" key={i}>
          <div className="row">
            <h2 className="grow path">{stages[i]}</h2>
            <small>
              {steps.filter(n => n.status === 'done').length} / {steps.length} 个节点已完成
            </small>
          </div>
          <div className="resource-title">
            <FileInput size={16} />
            <b>阶段资料</b>
            <small>{local.length}</small>
          </div>
          {local.map(m => (
            <button className="ref-row" key={m.id} onClick={() => open({ name: 'article', id: m.id })}>
              <span className="item-name">
                <b className="ellipsis">{m.name}</b>
                <small className="ellipsis">
                  {m.from ? '来自 ' + m.from.flowName + ' / ' + m.from.stage : '直接导入'} · {when(m.at)}
                </small>
              </span>
              <ArrowUpRight size={15} />
            </button>
          ))}
          {!local.length && (
            <p className="hint">还没有本阶段专用的资料。可从文件导入，或从其他流程交付产物。</p>
          )}
          <small>
            另有{' '}
            {
              w.materials.filter(
                m => m.phase === undefined && steps.some(n => materialsFor(w, n).includes(m)),
              ).length
            }{' '}
            份全局资料供本阶段使用。
          </small>
          <div className="resource-title">
            <Boxes size={16} />
            <b>节点产物</b>
            <small>{results.length}</small>
          </div>
          {results.map(n => (
            <div className="row delivery-row" key={n.id}>
              <button
                className="grow ref-row"
                onClick={() => {
                  open(null)
                  focus(n.id)
                  select(n.id, 'output')
                }}
              >
                <span className="grow ellipsis">
                  {n.ticket ? n.ticket + ' · ' : ''}
                  {n.title} · v{n.revisions.length}
                </span>
                <StateTag s={n} w={w} plain />
              </button>
              <Button
                className="small"
                disabled={n.status !== 'done' || n.stale}
                onClick={() => open({ name: 'handoff', id: n.id })}
              >
                <Send size={13} />
                交付
              </Button>
            </div>
          ))}
          {!results.length && <p className="hint">节点有产出后会显示在这里。完成并确认后可交付。</p>}
          <div className="resource-title">
            <Send size={16} />
            <b>交付记录</b>
            <small>{outgoing.length}</small>
          </div>
          {outgoing.map(d => (
            <div key={d.material} className="receipt">
              <b>
                {d.title} · v{d.version}
              </b>
              <ArrowRight size={13} />
              <span className="grow path">
                {d.targetName} / {d.targetStage}
              </span>
              <small>{when(d.at)}</small>
            </div>
          ))}
          {!outgoing.length && <p className="hint">尚未交付产物。交付后可以追溯接收流程、阶段和版本。</p>}
        </div>
      </div>
    </Modal>
  )
}

export function Collaboration() {
  const { flow: w, selected: s, select, toast, sync, settings, changeTab } = useStudio()
  const targets = w.steps.filter(n => n !== s)
  const [to, choose] = useState(targets.find(n => s.deps.includes(n.id))?.id || targets[0]?.id || '')
  const [attach, set] = useState(false)
  const [busy, wait] = useState(false)
  const [text, type] = useDraft('question/' + w.id + '/' + (s.instanceId || s.id))
  const peer = targets.find(n => n.id === to)
  const agent = peer && executor(w, peer)
  const exchanges = (w.exchanges ?? [])
    .filter(
      q =>
        (q.from === s.id && q.fromInstance === s.instanceId) ||
        (q.to === s.id && q.toInstance === s.instanceId),
    )
    .reverse()
  const running = exchanges.some(q => q.status === 'running' && q.from === s.id)
  async function send() {
    if (!peer || running || busy || !text.trim()) return
    wait(true)
    try {
      await api({ cmd: 'consult', flow: w.id, id: s.id, to, question: text.trim(), attach })
      type('')
      set(false)
      await sync()
    } finally {
      wait(false)
    }
  }
  function quote(title: string, reply: string) {
    const key = draftKey(w.id, s.instanceId || s.id)
    const before = localStorage.getItem(key)
    const text = [before, '「' + title + '」的协作意见\n' + reply + '\n\n请结合这些意见继续处理。']
      .filter(Boolean)
      .join('\n\n')
    if (text.length > 150000) {
      toast('内容过长，请复制需要的部分。', true)
      return
    }
    localStorage.setItem(key, text)
    changeTab('chat')
    toast('已附到对话草稿，尚未发送')
  }
  return (
    <div className="collaboration">
      <div className="row">
        <MessageCircleMore size={18} />
        <h3>请教其他节点</h3>
      </div>
      {targets.length ? (
        <div className="form">
          <label>
            接收节点
            <Select aria-label="接收节点" value={to} onChange={e => choose(e.target.value)}>
              {targets.map(n => (
                <option key={n.id} value={n.id}>
                  {stagesOf(w)[n.phase]} / {n.ticket ? n.ticket + ' · ' : ''}
                  {n.title}
                </option>
              ))}
            </Select>
          </label>
          {agent && (
            <div className="row peer-line">
              <AgentIcon agent={agent} />
              <b className="ellipsis">
                {peer && botOf(peer).name} · {names[agent]}
              </b>
              <small className="ellipsis">
                {agent === 'demo'
                  ? '本地模拟回复'
                  : (peer?.bot?.model ??
                      peer?.model ??
                      (peer?.bot?.sandbox || peer?.sandbox ? '' : settings.agents[agent].model)) ||
                    'CLI 默认模型'}
              </small>
            </div>
          )}
          <textarea
            value={text}
            rows={3}
            maxLength={150000}
            placeholder="希望对方补充什么信息或核对什么风险？"
            onChange={e => type(e.target.value)}
          />
          <div className="row">
            <label className="check-item grow">
              <input
                type="checkbox"
                checked={attach && !!output(s)}
                disabled={!output(s)}
                onChange={e => set(e.target.checked)}
              />
              附带当前产物{output(s) ? ' v' + s.revisions.length : ''}
            </label>
            <Button className="primary" disabled={busy || running || !text.trim() || !peer} onClick={send}>
              <Send size={14} />
              发起协作
            </Button>
          </div>
          <p className="hint">
            使用对方的执行器、模型、指令和技能，只读咨询当前项目。不传整段聊天，不改变两边的执行进度。
            {agent === 'dsh' ? 'DSH 需要支持 read-only 权限预设。' : ''}
          </p>
        </div>
      ) : (
        <p className="hint">再添加一个节点，即可请它的 Agent 辅助核查。</p>
      )}
      <div className="resource-title">
        <Inbox size={16} />
        <b>协作记录</b>
        <small>{exchanges.length}</small>
      </div>
      {exchanges.map(q => {
        const own = q.from === s.id
        const source = w.steps.find(n => n.id === q.from && n.instanceId === q.fromInstance)
        return (
          <article key={q.id} className="exchange">
            <div className="row">
              <b className="ellipsis">{q.fromTitle}</b>
              <ArrowRight size={13} />
              <b className="grow ellipsis">{q.toTitle}</b>
              {source && (
                <IconButton title="查看协作动向" onClick={() => select(source.id, 'events', q.id)}>
                  <ArrowUpRight size={15} />
                </IconButton>
              )}
            </div>
            <small>
              {when(q.at)} · {names[q.agent]} {q.model}
              {q.attachment ? ' · 附 v' + q.attachment : ''}
            </small>
            <p>{q.question}</p>
            {q.status === 'running' ? (
              <div className="row">
                <RefreshCw size={14} className="spin" />
                <small className="grow">等待回复…</small>
                <IconButton title="停止协作" onClick={() => api({ cmd: 'stop', flow: w.id, runId: q.id })}>
                  <Square size={13} />
                </IconButton>
              </div>
            ) : q.error ? (
              <div className="warning-block">{q.error}</div>
            ) : (
              <>
                <Markdown text={q.reply || ''} />
                <div className="row">
                  <span className="grow" />
                  <CopyButton text={q.reply || ''} />
                  {own && !q.revision && s.status !== 'done' && s.status !== 'running' && q.reply && (
                    <Button className="small" onClick={() => quote(q.toTitle, q.reply!)}>
                      引用到对话
                    </Button>
                  )}
                </div>
              </>
            )}
          </article>
        )
      })}
      {!exchanges.length && (
        <Empty icon={MessageCircleMore} title="还没有协作记录">
          <p>提问与回复会在两个节点中保留。</p>
        </Empty>
      )}
    </div>
  )
}
