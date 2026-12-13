import { useEffect, useState, useRef } from 'react'
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Handle,
  Position,
  MarkerType,
  Panel,
  useReactFlow,
} from '@xyflow/react'
import type { Node, NodeProps, Edge, XYPosition } from '@xyflow/react'
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  Circle,
  CircleAlert,
  FileCode2,
  GitFork,
  LoaderCircle,
  Maximize,
  Plus,
  Minus,
  ShieldCheck,
  Network,
  Workflow as Steps,
} from 'lucide-react'
import type { Ticket } from '../shared/types'
import { blockers, ready, specItems, taskPhaseOf, needsVerdict } from '../shared/workflow'
import { assignedTo, activePlan } from '../shared/report'
import { strategyName } from '../shared/tickets'
import { useStudio, cn, Button, IconButton, state } from './ui'
import { elk } from './layout'
type TaskNode = Node<{ ticket: Ticket; relay: (id: string) => void }, 'task'>
const states = ['done', 'running', 'waiting', 'error', 'cancelled']
function Task({ data: { ticket: t, relay } }: NodeProps<TaskNode>) {
  const { flow: w, selected, select, panel } = useStudio()
  const nodes = w.steps.filter(n => n.ticket === t.id)
  const pending = nodes.filter(n => n.status !== 'done')
  const next =
    pending.find(n => ['error', 'running', 'waiting', 'cancelled'].includes(n.status)) ??
    pending[0] ??
    nodes.at(-1)
  if (!next) return null
  const missing = blockers(w, next)
  const Status = state(w, next)
  const label = missing.length
    ? '等待 ' + missing.map(n => n.ticket ?? n.title).join('、')
    : next.merge && next.status === 'idle'
      ? '等待合入'
      : next.status === 'done'
        ? '全部通过'
        : Status.label
  return (
    <div
      className={cn(
        'task-node',
        panel && selected.ticket === t.id && 'selected',
        !pending.length && 'passed',
        next.status === 'running' && 'running',
        next.status === 'error' && 'blocked',
      )}
    >
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <button className="task-top" onClick={() => select(next.id)}>
        <span className="task-id">{t.id}</span>
        <b className="grow ellipsis" title={t.title}>
          {t.title}
        </b>
        <ArrowUpRight size={15} />
      </button>
      <div className="task-line">
        <span className="ellipsis">
          {strategyName(t)} · {t.criteria.length} 项验收
        </span>
        <span className={cn('ellipsis', 'task-label', Status.color)} title={label}>
          {label}
        </span>
      </div>
      <div className="task-steps">
        {nodes.map(n => {
          const Icon =
            n.status === 'done'
              ? Check
              : n.status === 'running'
                ? LoaderCircle
                : ['waiting', 'cancelled', 'error'].includes(n.status)
                  ? CircleAlert
                  : Circle
          const text = n.merge
            ? '合入'
            : n.kind === 'test'
              ? '测试'
              : n.kind === 'build'
                ? '实现'
                : n.kind === 'review'
                  ? '审查'
                  : n.kind === 'verify'
                    ? '验证'
                    : n.id.endsWith('-research')
                      ? '调研'
                      : '复核'
          return (
            <button
              key={n.id}
              title={n.title + ' · ' + state(w, n).label}
              className={cn(
                'task-part',
                states.includes(n.status) && n.status,
                panel && selected.id === n.id && 'picked',
              )}
              onClick={() => select(n.id)}
            >
              <Icon size={12} className={n.status === 'running' ? 'spin' : ''} />
              {text}
            </button>
          )
        })}
      </div>
      <button className="task-open" onClick={() => relay(next.id)}>
        <FileCode2 size={13} />
        <span className="grow ellipsis" title={t.files?.join('、')}>
          {t.files?.join('、') || t.brief}
        </span>
        <span>展开节点</span>
        <ChevronRight size={13} />
      </button>
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </div>
  )
}
const nodeTypes = { task: Task }
export function TaskMap({ relay }: { relay: (id: string) => void }) {
  const { flow: w } = useStudio()
  const [pos, set] = useState<Record<string, XYPosition>>({})
  const ref = useRef<HTMLDivElement>(null)
  const { fitView, zoomIn, zoomOut } = useReactFlow()
  const edges: Edge[] = w.tickets.flatMap(t =>
    t.after.map(d => {
      const ok = w.steps.filter(n => n.ticket === d).every(n => n.status === 'done')
      const color = ok ? 'var(--wire-on)' : 'var(--wire)'
      return {
        id: 'dep-' + d + '-' + t.id,
        source: d,
        target: t.id,
        type: 'smoothstep',
        style: { stroke: color, strokeWidth: 2 },
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
      }
    }),
  )
  const signature = JSON.stringify(w.tickets.map(t => [t.id, t.after]))
  const width = 310,
    height = 155
  useEffect(() => {
    let ignore = false
    const layout = elk.layout({
      id: 'task-flow',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': 'DOWN',
        'elk.spacing.nodeNode': '42',
        'elk.layered.spacing.nodeNodeBetweenLayers': '60',
        'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      },
      children: w.tickets.map(t => ({ id: t.id, width, height })),
      edges: edges.map(e => ({ id: e.id, sources: [e.source], targets: [e.target] })),
    })
    void layout.then(
      graph => {
        if (ignore) return
        const cards = graph.children ?? []
        const center = (Math.min(...cards.map(n => n.x ?? 0)) + Math.max(...cards.map(n => n.x ?? 0))) / 2
        set(
          Object.fromEntries(
            cards.map(n => [
              n.id,
              { x: cards.filter(other => other.y === n.y).length === 1 ? center : (n.x ?? 0), y: n.y ?? 0 },
            ]),
          ),
        )
      },
      () => {
        if (!ignore) set(Object.fromEntries(w.tickets.map((t, i) => [t.id, { x: 0, y: i * (height + 42) }])))
      },
    )
    return () => {
      ignore = true
    }
  }, [signature])
  const fit = () => void fitView({ padding: 0.15, minZoom: 0.1, maxZoom: 1.12 })
  useEffect(() => {
    if (!ref.current || !Object.keys(pos).length) return
    const observer = new ResizeObserver(() => fit())
    observer.observe(ref.current)
    const timer = window.setTimeout(fit, 80)
    return () => {
      clearTimeout(timer)
      observer.disconnect()
    }
  }, [pos])
  const nodes: TaskNode[] = w.tickets.map(t => ({
    id: t.id,
    type: 'task',
    position: pos[t.id] ?? { x: 0, y: 0 },
    width,
    height,
    data: { ticket: t, relay },
    ariaLabel: t.title,
  }))
  return (
    <div className="canvas-view task-view" ref={ref}>
      <ReactFlow<TaskNode>
        nodes={Object.keys(pos).length ? nodes : []}
        edges={edges}
        nodeTypes={nodeTypes}
        minZoom={0.1}
        maxZoom={1.7}
        nodesDraggable={false}
        nodesConnectable={false}
        deleteKeyCode={null}
        zoomOnDoubleClick={false}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} color="var(--dots)" gap={21} size={1.15} />
        <Panel position="bottom-left">
          <div className="dock">
            <IconButton title="缩小" onClick={() => zoomOut()}>
              <Minus />
            </IconButton>
            <IconButton title="适应画布" onClick={fit}>
              <Maximize />
            </IconButton>
            <IconButton title="放大" onClick={() => zoomIn()}>
              <Plus />
            </IconButton>
          </div>
        </Panel>
      </ReactFlow>
    </div>
  )
}
export function TaskStrip({ map, toggle }: { map: boolean; toggle: (v: boolean) => void }) {
  const { flow: w, phase, focus, settings, open } = useStudio()
  if (!w.tickets.length || (phase !== 'all' && phase !== taskPhaseOf(w))) return null
  const tasks = w.steps.filter(n => n.ticket)
  const active = tasks.filter(n => n.status === 'running')
  const finished = w.tickets.filter(t => tasks.filter(n => n.ticket === t.id).every(n => n.status === 'done'))
  const gaps = tasks.filter(
    n => ['error', 'cancelled'].includes(n.status) || (n.status === 'waiting' && needsVerdict(n)),
  )
  const waiting = ready(w).filter(n => n.merge)
  const pending = gaps[0] ?? waiting[0]
  const source = w.steps.find(n => n.kind === 'spec')
  const spec = specItems(source)
  const links = new Set(assignedTo(w, source).flatMap(t => t.covers ?? []))
  return (
    <div className="task-strip">
      <div className="batch-views">
        <button className={cn(!map && 'on')} onClick={() => toggle(false)}>
          <Steps size={14} />
          执行节点
        </button>
        <button className={cn(map && 'on')} onClick={() => toggle(true)}>
          <Network size={14} />
          任务图
        </button>
      </div>
      <div className="row task-figures">
        <b>{activePlan(w) ? finished.length + '/' + w.tickets.length + ' 项完成' : '旧计划 · 待确认'}</b>
        <span title={'本机并发上限 ' + settings.concurrency}>{active.length} 运行中</span>
        {!!spec.length && (
          <span className="spec-figure" title="计划关联的 Spec 条款数">
            已关联 {spec.filter((_, i) => links.has(i + 1)).length}/{spec.length} 条
          </span>
        )}
      </div>
      <span className="grow" />
      {pending ? (
        <button className={cn('flag-task', gaps.length && 'problem')} onClick={() => focus(pending.id)}>
          <CircleAlert size={14} />
          {gaps.length ? gaps.length + ' 项待复核' : waiting.length + ' 项待合入'}
          <ChevronRight size={13} />
        </button>
      ) : (
        <span className="task-policy">
          {w.isolated ? <GitFork size={13} /> : <ShieldCheck size={13} />}
          {w.isolated ? '隔离并行' : '共享工程'}
        </span>
      )}
      <Button className="small subtle" onClick={() => open({ name: 'resources', phase: taskPhaseOf(w) })}>
        交付
      </Button>
    </div>
  )
}
