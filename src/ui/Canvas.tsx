import { useState, useEffect } from 'react'
import {
  ReactFlow,
  ReactFlowProvider,
  Handle,
  Position,
  Background,
  BackgroundVariant,
  MarkerType,
  useReactFlow,
  BaseEdge,
  useViewport,
  MiniMap,
  Panel,
  ConnectionLineType,
} from '@xyflow/react'
import type { Node, Edge, NodeProps, Connection, OnNodeDrag, XYPosition, EdgeProps } from '@xyflow/react'
import { partTitle, projectGraph, visibleSteps, workTitle, taskGraph } from '../shared/task-graph'
import { useCanvasView } from './useCanvasView'
import { elk } from './layout'
import { fanLayout, smallCard } from './fan-layout'
import { TaskStrip, TaskMap } from './TaskMap'
import {
  GitFork,
  ChevronRight,
  Plus,
  Minus,
  LayoutGrid,
  Play,
  Square,
  Pause,
  List,
  Scan,
  PanelRightOpen,
  LocateFixed,
  Map,
  MessagesSquare,
  ArrowRight,
  MoreHorizontal,
  BookMarked,
  ListTree,
  FolderOpen,
  Blocks,
  Workflow,
} from 'lucide-react'
import type { Phase, Step } from '../shared/types'
import {
  node,
  blockers,
  isWrite,
  ready,
  isManual,
  stagesOf,
  taskPhaseOf,
  repoName,
  workspaceOf,
} from '../shared/workflow'
import { cn, STEP, Button, Empty, IconButton, Glyph, StateTag, Owner, useStudio, nextStep } from './ui'

const W = 250,
  H = 121,
  portH = 48
type Pos = Record<string, XYPosition>
type Datum = {
  step?: Step
  next?: Phase
  active?: boolean
  compact?: boolean
  small?: boolean
  overview?: boolean
  heading?: Phase
  future?: boolean
  lane?: number
}
type GraphNode = Node<Datum>
function Card({ data }: NodeProps<GraphNode>) {
  const { flow: w, open, changePhase, select } = useStudio()
  const phases = stagesOf(w)
  // React Flow may render the previous frame once after a graph edit. Use current dependencies.
  const s = data.step ? w.steps.find(n => n.id === data.step?.id) : undefined
  if (data.step && !s) return null
  if (data.heading !== undefined) {
    const group = visibleSteps(w).filter(s => s.phase === data.heading)
    return (
      <button className="phase-title nodrag" onClick={() => changePhase(data.heading!)}>
        <b>{String(data.heading + 1).padStart(2, '0')}</b>
        <strong>{phases[data.heading]}</strong>
        <small>
          {group.length
            ? group.filter(n => n.status === 'done').length + '/' + group.length
            : taskPhaseOf(w) === data.heading && !w.tickets.length
              ? '待拆分'
              : '空'}
        </small>
        <ChevronRight size={15} />
      </button>
    )
  }
  if (data.future)
    return (
      <button
        className="future nodrag"
        onClick={() => changePhase(w.steps.find(n => n.kind === 'plan')?.phase ?? 0)}
      >
        <Handle position={Position.Top} type="target" isConnectable={false} />
        <GitFork size={17} />
        <b>按任务展开</b>
        <small>实施 · 调研 · 验证</small>
        <Handle position={Position.Bottom} type="source" isConnectable={false} />
      </button>
    )
  if (!s)
    return (
      <button className="portal nodrag" onClick={() => changePhase(data.next!)}>
        <Handle position={Position.Top} isConnectable={false} type="target" />
        <span>前往</span>
        {phases[data.next!]}
        <ArrowRight size={16} />
      </button>
    )
  const repo = s.kind === 'repository' ? workspaceOf(w, s) : ''
  const ticket = w.tickets.find(t => t.id === s.ticket)
  const blocked = blockers(w, s).length
  const count = s.messages.filter(m => m.role === 'ai').length
  return (
    <div
      className={cn(
        'flow-card',
        data.compact && 'compact-card',
        data.small && 'small-card',
        data.overview && 'overview-card',
        data.active && 'picked',
        s.status === 'running' && 'running',
        s.status === 'done' && 'completed',
        blocked && 'locked',
      )}
    >
      <Handle type="target" position={Position.Top} />
      <div className="flow-main">
        <Glyph s={s} />
        <div className="grow">
          <h3 className="ellipsis" title={ticket ? ticket.title + ' · ' + s.title : s.title}>
            {data.overview && ticket ? ticket.id + ' · ' : ''}
            {repo && /^代码仓库 \d+ · /.test(s.title) ? s.title.split(' · ')[0] : workTitle(w, s)}
          </h3>
          <div
            className="flow-meta ellipsis"
            title={repo || s.document?.brief || ticket?.title || s.prompt || STEP[s.kind].role}
          >
            {repo
              ? repoName(repo)
              : s.document
                ? s.document.brief || '独立起草与确认'
                : ticket
                  ? ticket.id + ' · ' + partTitle(s, ticket)
                  : s.kind === 'custom' && s.prompt
                    ? s.prompt
                    : STEP[s.kind].role}
          </div>
        </div>
        {!s.merge && !data.compact && !data.overview && (
          <IconButton
            className="nodrag node-config"
            title={'设置 ' + s.title}
            onClick={e => {
              e.stopPropagation()
              select(s.id)
              open({ name: 'edit', id: s.id })
            }}
          >
            <MoreHorizontal size={16} />
          </IconButton>
        )}
      </div>
      <div className="flow-foot">
        <StateTag s={s} w={w} plain />
        <span className="grow" />
        {count > 0 && !data.compact && !data.overview && (
          <button
            title="查看对话"
            className="nodrag bubble-count"
            onClick={e => {
              e.stopPropagation()
              select(s.id, 'chat')
            }}
          >
            <MessagesSquare size={13} />
            {count}
          </button>
        )}
        <button
          className="nodrag node-owner"
          title={s.merge ? '由本人核对并合入' : isManual(s) ? '由本人确认，点击配置辅助 Agent' : '分配 Bot'}
          onClick={e => {
            e.stopPropagation()
            select(s.id)
            if (!s.merge) open({ name: 'assign', id: s.id })
          }}
        >
          <Owner s={s} w={w} />
        </button>
      </div>
      <Handle type="source" position={Position.Bottom} />
    </div>
  )
}
const nodeTypes = { step: Card }
const gap = 56
function Bridge({
  id,
  sourceX: sx,
  sourceY: sy,
  targetX: tx,
  targetY: ty,
  data,
  style,
  markerEnd,
}: EdgeProps) {
  const mid = Number(data?.mid) || (sx + tx) / 2
  const h = 19,
    r = 8
  const path = `M ${sx} ${sy} V ${sy + h - r} q 0 ${r} ${r} ${r} H ${mid - r} q ${r} 0 ${r} -${r} V ${ty - h + r} q 0 -${r} ${r} -${r} H ${tx - r} q ${r} 0 ${r} ${r} V ${ty}`
  return <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />
}
// Route long links around the outside of the cards so additional rows stay legible.
function Gutter({
  id,
  sourceX: sx,
  sourceY: sy,
  targetX: tx,
  targetY: ty,
  data,
  style,
  markerEnd,
}: EdgeProps) {
  const via = Number(data?.via)
  const side = via < sx ? -1 : 1
  const bend = 6
  const d = side * bend
  const path = `M ${sx} ${sy} v 10 q 0 6 ${d} 6 H ${via - d} q ${d} 0 ${d} 6 V ${ty - 22} q 0 6 ${-d} 6 H ${tx + d} q ${-d} 0 ${-d} 6 V ${ty}`
  return <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />
}
const edgeTypes = { bridge: Bridge, gutter: Gutter }
const laneOf = (n: GraphNode) => n.data.step?.phase ?? (n.data.future ? n.data.lane : n.data.heading)
async function overviewLayout(graph: GraphNode[], edges: Edge[], phases: readonly string[]) {
  const lanes = await Promise.all(
    phases.map(async (_, index) => {
      const cards = graph.filter(n => laneOf(n) === index && n.data.heading === undefined)
      if (!cards.length) return { coords: {} as Pos, min: 0, width: 196 }
      const ids = new Set(cards.map(n => n.id))
      const inner = edges.filter(e => ids.has(e.source) && ids.has(e.target))
      const coords = await place(cards, inner)
      const min = Math.min(...cards.map(n => coords[n.id].x))
      const max = Math.max(...cards.map(n => coords[n.id].x + n.width!))
      return { coords, min, width: max - min }
    }),
  )
  let x = 0
  const pos: Pos = {}
  for (const [i, lane] of lanes.entries()) {
    pos['heading' + i] = { x: x + (lane.width - 196) / 2, y: 0 }
    for (const [id, point] of Object.entries(lane.coords))
      pos[id] = { x: x + point.x - lane.min, y: point.y + 61 }
    x += lane.width + gap
    pos['mid' + i] = { x: x - gap / 2, y: 0 }
  }
  return pos
}
async function place(nodes: GraphNode[], edges: Edge[]) {
  const compact = nodes[0]?.data.compact
  const overview = nodes[0]?.data.overview
  const graph = await elk.layout({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'DOWN',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.spacing.nodeNode': overview ? '22' : compact ? '42' : '54',
      'elk.layered.spacing.nodeNodeBetweenLayers': overview ? '39' : compact ? '34' : '62',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.layered.crossingMinimization.forceNodeModelOrder': 'true',
    },
    children: nodes.map(n => ({ id: n.id, width: n.width!, height: n.height! })),
    edges: edges.map(e => ({ id: e.id, sources: [e.source], targets: [e.target] })),
  })
  const units = graph.children || []
  const pos: Pos = {}
  for (const n of units) pos[n.id] = { x: n.x || 0, y: n.y || 0 }
  if (units.length <= 60) {
    const rows = new globalThis.Map<number, typeof units>()
    for (const n of units) rows.set(n.y || 0, [...(rows.get(n.y || 0) || []), n])
    const center =
      (Math.min(...units.map(n => n.x || 0)) + Math.max(...units.map(n => (n.x || 0) + n.width))) / 2
    for (const row of rows.values())
      if (row.length === 1) pos[row[0].id].x = Math.round(center - row[0].width / 2)
  }
  return pos
}
export function Toolbar() {
  const { flow: w, open, phase, page, changePage, act, confirm, toast, focus, panel, selected } = useStudio()
  const runCount =
    w.steps.filter(n => n.status === 'running').length +
    (w.exchanges?.filter(n => !n.followUpOf && n.status === 'running').length ?? 0)
  const next = nextStep(w)
  const showTarget = !!w.steps.length && (!panel || selected.id !== next.id) && next.status !== 'done'
  async function go() {
    if (w.auto) {
      await act({ type: 'auto', enabled: false })
      toast('已暂停调度，正在运行的节点会继续')
      return
    }
    const candidates = ready(w).filter(n => !isManual(n) && n.kind !== 'challenge')
    if (!candidates.length) {
      if (w.steps.every(s => s.status === 'done')) {
        toast('已完成全部节点')
        return
      }
      const target = nextStep(w)
      focus(target.id)
      toast('请先处理「' + workTitle(w, target) + '」')
      return
    }
    if (!w.demo && !w.writeAllowed && candidates.some(isWrite)) {
      if (
        !(await confirm({
          title: '允许执行开发任务？',
          body:
            '可写节点将调用本地 CLI，修改以下项目并按任务运行测试。只对你信任的仓库授权，授权在退出应用后失效。\n\n' +
            w.root,
          ok: '授权并继续',
        }))
      )
        return
      await act({ type: 'write', allow: true })
    }
    await act({ type: 'auto', enabled: true })
  }
  return (
    <div className="flow-tools">
      <div className="view-switch">
        <IconButton
          title="画布视图"
          className={page === 'canvas' ? 'on' : ''}
          onClick={() => changePage('canvas')}
        >
          <Workflow />
        </IconButton>
        <IconButton
          title="列表视图"
          className={page === 'list' ? 'on' : ''}
          onClick={() => changePage('list')}
        >
          <List />
        </IconButton>
      </div>
      <div className="flow-heading">
        <strong className="ellipsis" title={phase === 'all' ? '全流程' : stagesOf(w)[phase]}>
          {phase === 'all' ? '全流程' : stagesOf(w)[phase]}
        </strong>
        <small>
          {w.tickets.length && phase === taskPhaseOf(w)
            ? taskGraph(w).tasks.length + ' 项任务'
            : visibleSteps(w).filter(n => phase === 'all' || n.phase === phase).length + ' 个节点'}
        </small>
      </div>
      <div className="grow" />
      {showTarget && (
        <button
          className={cn('jump-next', next.status === 'running' && 'live', next.status === 'error' && 'error')}
          title="定位下一项工作"
          onClick={() => focus(next.id)}
        >
          {next.status === 'running' ? <i className="blink" /> : <LocateFixed size={14} />}
          <span className="ellipsis">
            {next.status === 'running' ? '正在执行' : next.status === 'error' ? '运行失败' : '下一步'} ·{' '}
            {next.ticket ? next.ticket + ' ' : ''}
            {workTitle(w, next)}
          </span>
          <ChevronRight size={13} />
        </button>
      )}
      <div className="design-tools">
        <IconButton
          title="阶段资料与交付"
          onClick={() => open({ name: 'resources', phase: phase === 'all' ? undefined : phase })}
        >
          <FolderOpen size={16} />
        </IconButton>
        <IconButton title="管理流程阶段" onClick={() => open({ name: 'stages' })}>
          <ListTree size={16} />
        </IconButton>
        <IconButton title="保存为模板" onClick={() => open({ name: 'saveTemplate' })}>
          <BookMarked size={16} />
        </IconButton>
      </div>
      <Button className="add-node" title="添加节点" onClick={() => open({ name: 'add' })}>
        <Plus size={16} />
        <span>添加节点</span>
      </Button>
      {runCount > 0 && (
        <IconButton title="停止全部运行" className="red" onClick={() => apiStop(w.id)}>
          <Square size={15} />
        </IconButton>
      )}
      <Button
        className={cn('primary', 'run-flow', w.auto && 'working')}
        disabled={!w.steps.length}
        title="自动执行已就绪的节点，遇到人工环节暂停"
        onClick={go}
      >
        {w.auto ? <Pause size={15} /> : <Play size={14} fill="currentColor" />}
        {w.auto ? '暂停调度' : '运行流程'}
      </Button>
    </div>
  )
}
const apiStop = (flow: string) => window.tandem.invoke({ cmd: 'stop', flow })
function Board() {
  const {
    flow: w,
    selected,
    phase,
    select,
    act,
    changePhase,
    open,
    panel,
    setPanel,
    confirm,
    toast,
  } = useStudio()
  const [mapping, setMapping] = useState<Pos>({})
  const [manual, setManual] = useState<Pos>({})
  const phases = stagesOf(w),
    tasks = taskPhaseOf(w),
    planner = w.steps.find(n => n.kind === 'plan')
  const [mini, setMini] = useState(phase === tasks && w.tickets.length > 1)
  const [round, layout] = useState(0)
  const [fail, failed] = useState(false)
  const { setCenter } = useReactFlow()
  const aggregate = phase === 'all' && !!w.tickets.length
  const projection = aggregate ? projectGraph(w) : []
  const currentById = new globalThis.Map(projection.map(r => [r.id, r.current]))
  const displayed = (id: string) => currentById.get(id) ?? node(w, id)
  const filtered = aggregate
    ? projection.map(r => ({ ...r.current, id: r.id, deps: r.deps }))
    : w.steps.filter(s => phase === 'all' || s.phase === phase)
  const compact = phase === tasks && filtered.some(s => s.ticket)
  const overview = phase === 'all'
  const wrapped = !compact && !overview ? fanLayout(filtered) : undefined
  const exits = filtered.filter(s => w.steps.some(n => n.phase !== phase && n.deps.includes(s.id)))
  const fan =
    wrapped &&
    exits.every(s => s.id === wrapped.last) &&
    new Set(w.steps.filter(n => n.phase !== phase && n.deps.includes(wrapped.last)).map(n => n.phase)).size <=
      1
      ? wrapped
      : undefined
  const width = overview ? 196 : compact ? 304 : fan ? smallCard.width : W,
    height = overview ? 77 : compact ? 71 : fan ? smallCard.height : H
  const groups = new Set(filtered.map(s => s.id))
  const graph: GraphNode[] = filtered.map(s => ({
    id: s.id,
    type: 'step',
    width,
    height,
    position: { x: 0, y: 0 },
    data: {
      step: displayed(s.id),
      compact,
      overview,
      small: !!fan,
      active:
        panel &&
        (displayed(s.id).id === selected.id || !!(aggregate && s.ticket && selected.ticket === s.ticket)),
    },
    ariaLabel: workTitle(w, s),
    draggable: true,
  }))
  const edges: Edge[] = []
  const addEdge = (source: string, target: string, portal = false) => {
    const prev = displayed(source)
    const ok = prev.status === 'done'
    const next = !portal && displayed(target)
    const pending = next && next.status === 'running'
    const route =
      next && (next.inputs?.[prev.id] ?? (['ask', 'challenge'].includes(prev.kind) ? 'history' : 'result'))
    const stroke =
      route === 'history' ? 'var(--violet)' : ok ? 'var(--wire-on)' : pending ? 'var(--blue)' : 'var(--wire)'
    edges.push({
      id: source + '__' + target,
      source,
      target,
      type: 'smoothstep',
      animated: !!pending,
      selectable: false,
      style: {
        stroke,
        strokeWidth: ok ? 2.1 : 1.75,
        strokeDasharray: portal || route === 'order' ? '5 4' : '',
      },
      markerEnd: { type: MarkerType.ArrowClosed, width: 15, height: 15, color: stroke },
      pathOptions: { borderRadius: 22, offset: compact || overview ? 7 : 16 },
      data: { portal },
    } as Edge)
  }
  for (const s of filtered) for (const d of s.deps) if (groups.has(d)) addEdge(d, s.id)
  if (overview) {
    if (planner && tasks !== undefined && !w.tickets.length && !filtered.some(n => n.phase === tasks)) {
      graph.push({
        id: 'future',
        type: 'step',
        width,
        height: 110,
        position: { x: 0, y: 0 },
        data: { future: true, lane: tasks, overview },
        draggable: false,
        selectable: false,
        connectable: false,
      })
      // Each direct successor of the planner will wait for the generated leaves.
      for (const edge of edges.filter(e => e.source === planner.id)) {
        edge.source = 'future'
        edge.id = 'future__' + edge.target
        edge.style = { ...edge.style, strokeDasharray: '5 4' }
      }
      addEdge(planner.id, 'future', true)
    }
    for (const edge of edges) {
      const from = laneOf(graph.find(n => n.id === edge.source)!)
      const to = laneOf(graph.find(n => n.id === edge.target)!)
      if (from !== undefined && to === from + 1) {
        edge.type = 'bridge'
        edge.data = { mid: mapping['mid' + from]?.x }
        if (edge.source === 'future' || edge.target === 'future')
          edge.style = { ...edge.style, strokeDasharray: '5 4' }
      }
    }
    phases.forEach((_, i) =>
      graph.push({
        id: 'heading' + i,
        type: 'step',
        width,
        height: 42,
        position: { x: 0, y: 0 },
        data: { heading: i as Phase },
        draggable: false,
        selectable: false,
        connectable: false,
      }),
    )
  }
  const downstream = w.steps.filter(s => s.deps.some(d => groups.has(d)) && s.phase !== phase)
  if (phase !== 'all' && filtered.length)
    for (const nextStage of new Set(downstream.map(s => s.phase))) {
      const portalId = 'phase-portal:' + nextStage
      graph.push({
        id: portalId,
        data: { next: nextStage },
        position: { x: 0, y: 0 },
        width,
        height: compact ? 38 : portH,
        type: 'step',
        draggable: false,
        selectable: false,
        connectable: false,
      })
      const end = filtered.filter(s => downstream.some(n => n.phase === nextStage && n.deps.includes(s.id)))
      for (const src of end) addEdge(src.id, portalId, true)
    }
  if (fan) {
    for (const edge of edges) {
      const direct = edge.source === fan.head && edge.target === fan.sink
      const route = direct ? { via: -32 } : fan.routes[edge.id]
      if (!route) continue
      edge.type = 'gutter'
      edge.data = { ...edge.data, ...route }
    }
    for (const n of graph) if (n.id.startsWith('phase-portal:')) fan.points[n.id] = fan.portal
  }
  const signature = JSON.stringify([
    phase,
    graph.map(n => [n.id, laneOf(n), n.width]),
    edges.map(e => e.id),
    round,
  ])
  useEffect(() => {
    let cancel = false
    setMapping({})
    setManual({})
    failed(false)
    if (!graph.length) return
    ;(fan
      ? Promise.resolve(fan.points)
      : overview
        ? overviewLayout(graph, edges, phases)
        : place(graph, edges)
    )
      .then(p => {
        if (!cancel) setMapping(p)
      })
      .catch(() => {
        if (cancel) return
        failed(true)
        setMapping(Object.fromEntries(graph.map((n, i) => [n.id, { x: 0, y: i * (H + 55) }])))
      })
    return () => {
      cancel = true
    }
  }, [signature])
  const show = Object.keys(mapping).length > 0
  const nodes = graph.map(n => ({
    ...n,
    position: manual[n.id] || (phase !== 'all' && n.data.step?.position) || mapping[n.id] || n.position,
  }))
  const view = useCanvasView(w.id, phase, 'nodes', show ? nodes : [], mapping, !!fan)
  const onDrag: OnNodeDrag<GraphNode> = (_, n) => setManual(old => ({ ...old, [n.id]: n.position }))
  const onEnd: OnNodeDrag<GraphNode> = (_, n) => {
    setManual(old => ({ ...old, [n.id]: n.position }))
    if (phase !== 'all') void act({ type: 'layout', positions: { [n.id]: n.position } })
  }
  const onConnect = async (c: Connection) => {
    if (!groups.has(c.target) || !groups.has(c.source)) return
    const to = node(w, c.target)
    if (
      to.status !== 'idle' &&
      !(await confirm({
        title: '新增依赖会使已有结果过期',
        body: '从「' + to.title + '」起，已完成的下游需要重新运行。所有历史会保留。',
        ok: '添加依赖',
      }))
    )
      return
    await act({ type: 'connect', from: c.source, to: c.target })
    toast('已添加前置依赖')
  }
  function locate() {
    const pos = nodes.find(
      n =>
        n.data.step?.id === selected.id ||
        (aggregate && selected.ticket && n.data.step?.ticket === selected.ticket),
    )?.position
    if (pos) void setCenter(pos.x + width / 2, pos.y + height / 2, { zoom: 1, duration: 280 })
  }
  if (!filtered.length) {
    const waiting = phase === tasks && planner && !w.tickets.length
    return (
      <div className="blank-stage">
        <Empty
          icon={waiting ? GitFork : Blocks}
          title={waiting ? '开发任务待拆分' : w.steps.length ? '这个阶段还是空的' : '从一个节点开始'}
        >
          <p>
            {waiting
              ? '确认拆分计划后，任务会在这里展开。也可以直接添加自己的节点。'
              : '添加 AI 任务或人工确认节点，再从卡片底部拖到下一张卡片的顶部。'}
          </p>
          <div className="row">
            <Button className="primary" onClick={() => open({ name: 'add' })}>
              <Plus size={15} />
              创建节点
            </Button>
            {waiting ? (
              <Button onClick={() => changePhase(planner.phase)}>
                前往{phases[planner.phase]}
                <ArrowRight size={14} />
              </Button>
            ) : (
              <Button onClick={() => open({ name: 'stages' })}>编排阶段</Button>
            )}
          </div>
        </Empty>
      </div>
    )
  }
  return (
    <div className="canvas-view" ref={view.ref}>
      <ReactFlow<GraphNode>
        {...view.events}
        nodes={show ? nodes : []}
        edges={show ? edges : []}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        minZoom={0.1}
        maxZoom={1.8}
        nodesFocusable
        edgesFocusable={false}
        deleteKeyCode={null}
        connectionLineType={ConnectionLineType.SmoothStep}
        onNodeClick={(_, n) =>
          n.data.step &&
          select(
            n.data.step.id,
            n.data.step.merge ? 'output' : n.data.step.ticket && !aggregate ? 'chat' : undefined,
          )
        }
        onNodeDrag={onDrag}
        onNodeDragStop={onEnd}
        nodesConnectable={!aggregate}
        onConnect={aggregate ? undefined : onConnect}
        onNodeDoubleClick={(_, n) =>
          n.data.step &&
          (n.data.step.merge ? select(n.data.step.id, 'output') : open({ name: 'edit', id: n.data.step.id }))
        }
        onEdgeClick={(_, e) => {
          if (aggregate) {
            select(displayed(e.target).id)
            return
          }
          if (e.target.startsWith('phase-portal:')) return
          if (e.target === 'future') {
            if (planner) select(planner.id)
            return
          }
          const id = e.target
          const from = e.source === 'future' ? 'plan' : e.source
          open({ name: 'depend', id, from })
        }}
        proOptions={{ hideAttribution: true }}
        panOnDrag
        zoomOnDoubleClick={false}
        onlyRenderVisibleElements={false}
      >
        <Background variant={BackgroundVariant.Dots} color="var(--dots)" gap={21} size={1.15} />
        {mini && show && (
          <MiniMap<GraphNode>
            className="map"
            zoomable
            pannable
            nodeBorderRadius={7}
            nodeColor={n =>
              n.id === selected.id ? 'var(--accent)' : n.data?.step?.status === 'done' ? '#74c5ab' : '#cbd5dc'
            }
            style={{ width: 128, height: 88 }}
            maskColor="rgba(135,152,165,.15)"
          />
        )}
        <Panel position="bottom-left">
          <Dock
            fit={view.fit}
            locate={locate}
            mini={mini}
            toggle={() => setMini(!mini)}
            arrange={async () => {
              if (phase !== 'all') {
                await act({ type: 'layout', positions: null, phase })
              }
              view.reset()
              layout(x => x + 1)
              toast('已按依赖关系重新布局')
            }}
          />
        </Panel>
        {!panel && (
          <Panel position="top-right">
            <IconButton title="查看节点详情" className="float-icon" onClick={() => setPanel(true)}>
              <PanelRightOpen />
            </IconButton>
          </Panel>
        )}
        {fail && <Panel position="top-left">ELK 不可用，使用纵向排列</Panel>}
      </ReactFlow>
    </div>
  )
}
function Dock({
  fit,
  arrange,
  mini,
  toggle,
  locate,
}: {
  fit: () => void
  arrange: () => void
  mini: boolean
  toggle: () => void
  locate: () => void
}) {
  const { zoom } = useViewport(),
    { zoomIn, zoomOut } = useReactFlow()
  return (
    <div className="dock">
      <IconButton title="缩小" onClick={() => zoomOut({ duration: 160 })}>
        <Minus />
      </IconButton>
      <button className="zoom" onClick={fit} title="适应画布">
        {Math.round(zoom * 100)}%
      </button>
      <IconButton title="放大" onClick={() => zoomIn({ duration: 160 })}>
        <Plus />
      </IconButton>
      <i />
      <IconButton title="适应画布" onClick={fit}>
        <Scan />
      </IconButton>
      <IconButton title="定位选中节点" onClick={locate}>
        <LocateFixed />
      </IconButton>
      <IconButton title="小地图" onClick={toggle} className={mini ? 'toggled' : ''}>
        <Map />
      </IconButton>
      <i />
      <button className="layout-btn" onClick={arrange} title="ELK 分层自动布局">
        <LayoutGrid size={15} />
        自动布局
      </button>
    </div>
  )
}
export function Canvas() {
  const { flow, phase, surface } = useStudio()
  // Remember the user's explicit mode for this plan across list/board switches.
  // A newly approved plan starts with its delivery map.
  const planKey = 'task-map/' + flow.id
  const generation = flow.steps.find(s => s.ticket)?.instanceId ?? 'legacy'
  const [mode, setMode] = useState<{ key: string; expanded: boolean }>()
  let chosen = true
  try {
    chosen = localStorage.getItem(planKey) !== generation
  } catch {
    /* private storage */
  }
  if (mode?.key === planKey + generation) chosen = !mode.expanded
  function toggle(map: boolean) {
    setMode({ key: planKey + generation, expanded: !map })
    try {
      if (map) localStorage.removeItem(planKey)
      else localStorage.setItem(planKey, generation)
    } catch {
      /* use the current tab only */
    }
  }
  const taskView = !!flow.tickets.length && chosen && phase === taskPhaseOf(flow) && surface !== 'designer'
  return (
    <>
      {surface !== 'designer' && (
        <>
          <Toolbar />
          <TaskStrip map={taskView} toggle={toggle} />
        </>
      )}
      <ReactFlowProvider key={JSON.stringify([flow.id, phase, taskView])}>
        {taskView ? <TaskMap /> : <Board />}
      </ReactFlowProvider>
    </>
  )
}
