import { useState } from 'react'
import type { ReactNode } from 'react'
import { LayoutTemplate, PenLine, Plus, Save } from 'lucide-react'
import { createFlow, change, stagesOf } from '../shared/workflow'
import type { Blueprint } from '../shared/types'
import { builtin } from '../shared/templates'
import { Canvas } from './Canvas'
import { StagesNav } from './Shell'
import { Studio, Button, Modal, useStudio, nextStep } from './ui'
import type { Overlay, State, PhaseFilter } from './ui'

// The canvas edits an in-memory graph. Only a validated reusable definition crosses IPC on save.
export function TemplateEditor({
  id,
  graph,
  children,
}: {
  id: string
  graph: Blueprint
  children: (overlay: Overlay) => ReactNode
}) {
  const parent = useStudio()
  const [flow, update] = useState(() =>
    createFlow({ name: graph.name, goal: '', root: '' }, graph, parent.settings),
  )
  const [dirty, mark] = useState(false)
  const [dialog, display] = useState<Overlay | null>(null)
  const [phase, setPhase] = useState<PhaseFilter>(0)
  const [selectedId, select] = useState('')
  const activePhase = phase === 'all' || stagesOf(flow)[phase] ? phase : 0
  const visible = flow.steps.filter(n => activePhase === 'all' || n.phase === activePhase)
  const selected = visible.find(n => n.id === selectedId) ?? visible[0] ?? nextStep(flow)
  const close = async () => {
    if (
      dirty &&
      !(await parent.confirm({
        title: '放弃尚未保存的编排？',
        body: '关闭后会丢失本次编辑，原有模板保持不变。',
        ok: '放弃修改',
        danger: true,
      }))
    )
      return
    parent.open({ name: 'templates', id })
  }
  const value: State = {
    ...parent,
    surface: 'designer',
    flow,
    selected,
    phase: activePhase,
    runs: [],
    panel: true,
    wide: false,
    page: 'canvas',
    select,
    changePhase: p => {
      setPhase(p)
      select('')
    },
    open: next => {
      if (next?.name === 'templates' || next?.name === 'settings') parent.open(next)
      else display(next)
    },
    act: async op => {
      if (!['stages', 'configure', 'assign', 'layout', 'add', 'remove', 'route', 'connect'].includes(op.type))
        throw Error('这里只能编辑流程编排')
      const copy = structuredClone(flow)
      change(copy, op, parent.settings)
      update(copy)
      mark(true)
      return copy
    },
    advance: (updated, _, to) => {
      const target = updated.steps.find(n => n.id === to)
      select(target?.id ?? '')
      if (target) setPhase(target.phase)
    },
    exec: async () => {
      throw Error('请在需求中运行节点')
    },
  }
  return (
    <Studio.Provider value={value}>
      <Modal
        title={'编辑编排 · ' + graph.name}
        sub="双击节点修改配置，拖动连接点设置依赖。保存后可在新需求中选用。"
        icon={LayoutTemplate}
        size="template-editor"
        onClose={close}
        footer={
          <>
            <Button onClick={() => display({ name: 'add' })}>
              <Plus size={15} />
              添加节点
            </Button>
            {!!visible.length && (
              <Button onClick={() => display({ name: 'edit', id: selected.id })}>
                <PenLine size={15} />
                编辑节点
              </Button>
            )}
            <span className="grow" />
            <Button onClick={close}>返回模板库</Button>
            <Button
              className="primary"
              onClick={() => display({ name: 'saveTemplate', id: builtin(id) ? undefined : id })}
            >
              <Save size={15} />
              保存为模板
            </Button>
          </>
        }
      >
        <StagesNav />
        <Canvas />
      </Modal>
      {dialog && children(dialog)}
    </Studio.Provider>
  )
}
