import { useCanvasView } from './useCanvasView'
import { useEffect, useState } from 'react'
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Handle,
  Position,
  MarkerType,
  Panel,
  MiniMap,
  useReactFlow,
  useViewport,
} from '@xyflow/react'
import type { Node, NodeProps, Edge, XYPosition } from '@xyflow/react'
import {
  ChevronRight,
  CircleAlert,
  Crosshair,
  GitFork,
  ListChecks,
  Maximize,
  Plus,
  Minus,
  ShieldCheck,
  Network,
  Workflow as Steps,
} from 'lucide-react'
import type { Step } from '../shared/types'
import { blockers, ready, specItems, taskPhaseOf, needsVerdict } from '../shared/workflow'
import { assignedTo, activePlan } from '../shared/report'
import { bundleCandidates, partTitle, projectGraph, taskGraph, workTitle } from '../shared/task-graph'
import type { WorkItem } from '../shared/task-graph'
import { needsChoice } from '../shared/resolution'
import { useStudio, cn, Button, IconButton, Owner, StateTag, Select, state } from './ui'
import { elk } from './layout'

type TaskNode = Node<{ current: Step; item?: WorkItem }, 'task'>
function Task({ data: { current: s, item } }: NodeProps<TaskNode>) {
  const { flow: w, selected, select, panel, open } = useStudio()
  const t = item?.ticket
  const missing = blockers(w, s)
  const waiting = missing.map(n => workTitle(w, n)).join('、')
  const action = missing.length
    ? '等待 ' + (missing.length > 1 ? missing.map(n => n.ticket ?? n.title).join('、') : waiting)
    : s.status === 'done'
      ? '已完成'
      : s.feedback
        ? '按反馈修改'
        : t
          ? partTitle(s, t)
          : state(w, s).label
  const title = workTitle(w, s)
  return (
    <div
      className={cn(
        'task-node',
        s.status === 'done' && 'passed',
        s.status === 'running' && 'running',
        (s.status === 'error' || s.status === 'cancelled') && 'blocked',
        panel && (t ? selected.ticket === t.id : selected.id === s.id) && 'selected',
      )}
    >
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="delivery-open nodrag">
        <button className="delivery-body" onClick={() => select(s.id)} aria-label={'查看' + title}>
          <span className="delivery-line">
            <span className="task-id" title={t?.id}>
              {t?.id || '节点'}
            </span>
            <StateTag w={w} s={s} plain />
            <span className="grow" />
            {t && (
              <span className="delivery-criteria">
                <ListChecks size={14} />
                {t.criteria.length} 项验收
              </span>
            )}
          </span>
          <strong title={title}>{title}</strong>
          <span className="delivery-desc">{t?.brief || s.prompt || s.title}</span>
        </button>
        <div className="delivery-line delivery-foot">
          <button
            className="task-owner"
            title={s.merge ? '核对合入' : '分配 Bot'}
            onClick={() => {
              select(s.id, s.merge ? 'output' : undefined)
              if (!s.merge) open({ name: 'assign', id: s.id })
            }}
          >
            <Owner s={s} w={w} />
          </button>
          <button className="grow task-go" onClick={() => select(s.id)} title={waiting || action}>
            <span className="ellipsis">{action}</span>
            <ChevronRight size={14} />
          </button>
        </div>
      </div>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  )
}
const nodeTypes = { task: Task }
const width = 318,
  height = 176
export function TaskMap() {
  const { flow: w, phase, selected, select } = useStudio()
  const [pos, set] = useState<Record<string, XYPosition>>({})
  const { zoomIn, zoomOut, setCenter } = useReactFlow()
  const { zoom } = useViewport()
  const rows = projectGraph(w, true).filter(r => r.current.phase === phase)
  const visible = new Map(rows.map(r => [r.id, r]))
  const edges: Edge[] = rows.flatMap(row =>
    row.deps
      .filter(id => visible.has(id))
      .map(source => {
        const color = visible.get(source)?.current.status === 'done' ? 'var(--wire-on)' : 'var(--wire)'
        return {
          id: JSON.stringify([source, row.id]),
          source,
          target: row.id,
          type: 'smoothstep',
          style: { stroke: color, strokeWidth: 1.7 },
          markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
        }
      }),
  )
  // A progress update must not move tasks or reset the user's camera.
  const signature = JSON.stringify(rows.map(r => [r.id, r.deps]))
  useEffect(() => {
    let ignore = false
    const grid = () => {
      const n = Math.min(3, rows.length)
      if (!ignore)
        set(
          Object.fromEntries(
            rows.map(({ id }, i) => [
              id,
              { x: (i % n) * (width + 32), y: Math.floor(i / n) * (height + 32) },
            ]),
          ),
        )
    }
    if (!edges.length) grid()
    else
      void elk
        .layout({
          id: 'task-flow',
          layoutOptions: {
            'elk.algorithm': 'layered',
            'elk.direction': 'RIGHT',
            'elk.spacing.nodeNode': '30',
            'elk.layered.spacing.nodeNodeBetweenLayers': '66',
            'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
            'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
          },
          children: rows.map(({ id }) => ({ id, width, height })),
          edges: edges.map(e => ({ id: e.id, sources: [e.source], targets: [e.target] })),
        })
        .then(graph => {
          if (ignore) return
          const cards = graph.children ?? []
          const points = Object.fromEntries(cards.map(n => [n.id, { x: n.x ?? 0, y: n.y ?? 0 }]))
          // Centre a single join on its parallel inputs. Keep ELK's ordering and
          // spacing intact when the same column also contains other tasks.
          for (const card of cards) {
            const point = points[card.id]
            const parents = (visible.get(card.id)?.deps ?? []).flatMap(id => (points[id] ? [points[id]] : []))
            if (parents.length < 2 || cards.some(n => n !== card && Math.abs((n.x ?? 0) - point.x) < width))
              continue
            if (parents.every(p => p.x === parents[0].x)) {
              const ys = parents.map(p => p.y)
              point.y = (Math.min(...ys) + Math.max(...ys)) / 2
            }
          }
          set(points)
        })
        .catch(grid)
    return () => {
      ignore = true
    }
  }, [signature])
  const nodes: TaskNode[] = rows.every(r => pos[r.id])
    ? rows.map(({ id, current, item }) => ({
        id,
        type: 'task',
        position: pos[id],
        width,
        height,
        data: { current, item },
        ariaLabel: workTitle(w, current),
      }))
    : []
  const target =
    rows.find(r => r.item?.members.some(n => n.id === selected.id) || r.current.id === selected.id) ??
    rows.find(r => r.current.status !== 'done' && !blockers(w, r.current).length) ??
    rows.find(r => r.current.status !== 'done') ??
    rows[0]
  const view = useCanvasView(w.id, phase, 'map', nodes, pos, false, target?.id)
  const locate = (id?: string) => {
    if (id && pos[id])
      void setCenter(pos[id].x + width / 2, pos[id].y + height / 2, {
        zoom: Math.max(zoom, 0.96),
        duration: 200,
      })
  }
  return (
    <div className="canvas-view task-view" ref={view.ref}>
      <ReactFlow<TaskNode>
        {...view.events}
        nodes={nodes}
        edges={nodes.length ? edges : []}
        nodeTypes={nodeTypes}
        minZoom={0.1}
        maxZoom={1.7}
        onNodeClick={(event, n) => {
          if (!(event.target as Element).closest('button')) select(n.data.current.id)
        }}
        nodesDraggable={false}
        nodesConnectable={false}
        deleteKeyCode={null}
        zoomOnDoubleClick={false}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} color="var(--dots)" gap={21} size={1.15} />
        {nodes.length > 6 && (
          <MiniMap<TaskNode>
            className="map"
            position="bottom-right"
            pannable
            zoomable
            style={{ width: 134, height: 87 }}
            nodeBorderRadius={7}
            maskColor="rgba(135,152,165,.15)"
            nodeColor={n =>
              n.id === target?.id
                ? 'var(--accent)'
                : n.data?.current?.status === 'done'
                  ? 'var(--wire-on)'
                  : '#cbd5dc'
            }
          />
        )}
        <Panel position="bottom-left">
          <div className="dock">
            <IconButton title="缩小" onClick={() => zoomOut()}>
              <Minus />
            </IconButton>
            <span>{Math.round(zoom * 100)}%</span>
            <IconButton title="放大" onClick={() => zoomIn()}>
              <Plus />
            </IconButton>
            <IconButton title="适应画布" onClick={view.fit}>
              <Maximize />
            </IconButton>
            <IconButton title="定位当前任务" onClick={() => locate(target?.id)}>
              <Crosshair />
            </IconButton>
            {nodes.length > 3 && (
              <div className="task-jump">
                <Select
                  value=""
                  aria-label="定位任务"
                  onChange={e => {
                    const row = visible.get(e.target.value)
                    if (row) {
                      select(row.current.id)
                      locate(row.id)
                    }
                  }}
                >
                  <option value="" disabled>
                    定位任务
                  </option>
                  {rows.map(r => (
                    <option value={r.id} key={r.id}>
                      {r.item ? r.item.ticket.id + ' · ' : ''}
                      {workTitle(w, r.current)} · {state(w, r.current).label}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </div>
        </Panel>
      </ReactFlow>
    </div>
  )
}
export function TaskStrip({ map, toggle }: { map: boolean; toggle: (v: boolean) => void }) {
  const { flow: w, phase, focus, settings, open, confirm, act, toast, selected, advance } = useStudio()
  if (!w.tickets.length || phase !== taskPhaseOf(w)) return null
  const { tasks: items, support } = taskGraph(w)
  const tasks = w.steps.filter(n => n.ticket)
  const candidates = map ? [] : bundleCandidates(w)
  async function bundle() {
    const plan = activePlan(w)?.revisions.at(-1)?.id
    if (!plan || !candidates.length) return
    const ids = candidates.map(i => i.ticket.id)
    const count = candidates.length
    const affected = candidates.find(c => c.members[0].id === selected.id)
    if (
      !(await confirm({
        title: '合并 ' + count + ' 项任务的测试与实施？',
        body:
          '仅处理尚未开始的标准步骤（' +
          ids.join('、') +
          '）。开发 Bot 会在实施中先补测试、再实现和回归，原测试 Bot 不再单独启动。\n\n任务执行步骤从 ' +
          tasks.length +
          ' 减少到 ' +
          (tasks.length - count) +
          '。保留历史、独立审查、原有验证与合入要求。后续写入需重新授权。',
        ok: '确认合并步骤',
      }))
    )
      return
    const next = await act({ type: 'bundleTests', plan, ids })
    if (affected) advance(next, 'plan', affected.members[1].id)
    toggle(true)
    toast('已合并 ' + count + ' 项的测试与实施，独立审查已保留。')
  }
  const active = tasks.filter(n => n.status === 'running')
  const finished = items.filter(item => item.current.status === 'done')
  const gaps = tasks.filter(
    n => ['error', 'cancelled'].includes(n.status) || (n.status === 'waiting' && needsVerdict(n)),
  )
  const waiting = ready(w).filter(n => n.merge)
  const decisions = gaps.filter(needsChoice)
  const pending = decisions[0] ?? gaps[0] ?? waiting[0]
  const source = w.steps.find(n => n.kind === 'spec')
  const spec = specItems(source)
  const links = new Set(assignedTo(w, source).flatMap(t => t.covers ?? []))
  return (
    <div className="task-strip">
      <div className="batch-views">
        <button className={cn(map && 'on')} onClick={() => toggle(true)}>
          <Network size={14} />
          任务图
        </button>
        <button
          className={cn(!map && 'on')}
          onClick={() => toggle(false)}
          title="展开执行步骤，编辑实际依赖连线"
        >
          <Steps size={14} />
          步骤连线
        </button>
      </div>
      <div className="row task-figures">
        <b>
          {!map
            ? tasks.length + ' 个执行步骤'
            : activePlan(w)
              ? finished.length + '/' + items.length + ' 项完成'
              : '旧计划 · 待确认'}
        </b>
        <span title={'本机并发上限 ' + settings.concurrency}>{active.length} 运行中</span>
        {map && !!spec.length && (
          <span className="spec-figure" title="计划关联的 Spec 条款数">
            已关联 {spec.filter((_, i) => links.has(i + 1)).length}/{spec.length} 条
          </span>
        )}
      </div>
      {candidates.length > 0 && (
        <Button
          className="small soft bundle-tests"
          onClick={bundle}
          title={'将 ' + candidates.length + ' 项未开始任务的测试并入实施，保留审查'}
        >
          合并测试与实施
        </Button>
      )}
      {map && support.length > 0 && (
        <div className="task-support">
          <Select aria-label="前置与验证" value="" onChange={e => focus(e.target.value)}>
            <option value="" disabled>
              前置与验证 {support.filter(t => t.current.status === 'done').length}/{support.length}
            </option>
            {support.map(({ ticket, current }) => (
              <option key={ticket.id} value={current.id}>
                {ticket.id} · {ticket.title} · {state(w, current).label}
              </option>
            ))}
          </Select>
        </div>
      )}
      <span className="grow" />
      {pending ? (
        <button className={cn('flag-task', gaps.length && 'problem')} onClick={() => focus(pending.id)}>
          <CircleAlert size={14} />
          {gaps.length === 1
            ? state(w, pending).label
            : decisions.length
              ? decisions.length + ' 项等你处理'
              : gaps.length
                ? gaps.length + ' 项未通过'
                : waiting.length + ' 项待合入'}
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
