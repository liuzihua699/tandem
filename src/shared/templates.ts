import { blueprintSchema, phases } from './types.ts'
import type { Blueprint, Kind, Skill, Workflow, TemplateInfo } from './types.ts'

export const defaultId = 'four-steps'
export const blankId = 'blank'
export const uniqueKinds: Kind[] = ['repository', 'plan', 'spec', 'sign', 'accept']
export const builtin = (id: string) => (id === defaultId ? fourSteps() : id === blankId ? blank() : undefined)

export function blank(): Blueprint {
  return {
    format: 'tandem/v1',
    name: '空白画布',
    description: '从第一个节点开始，自由添加阶段和连线。',
    stages: ['工作阶段'],
    steps: [],
  }
}
export function fourSteps(): Blueprint {
  const item = (kind: Kind, title: string, phase: number, deps: string[], skill?: Skill) => ({
    id: kind,
    title,
    kind,
    phase,
    deps,
    skill,
    prompt: '',
  })
  return {
    format: 'tandem/v1',
    name: '四步开发法',
    description: '研读资料和仓库，双向提问后选择交付文档，签署后再拆分开发任务。',
    stages: [...phases],
    taskPhase: 2,
    steps: [
      item('read', 'AI 研读文档', 0, [], 'domain-modeling'),
      item('meeting', '产品会议笔记', 0, []),
      item('repository', '代码仓库', 0, [], 'codebase-design'),
      item('ask', 'AI 向我提问', 0, ['read', 'meeting', 'repository'], 'grill-with-docs'),
      item('challenge', '我反问 AI', 0, ['ask'], 'grilling'),
      item('spec', '编写 Spec', 1, ['challenge'], 'to-spec'),
      item('sign', '确认需求文档', 1, ['spec']),
      item('plan', '开始实施', 1, ['sign'], 'to-tickets'),
      item('verify', '集成验证', 3, ['plan'], 'tdd'),
      item('accept', '交付验收', 3, ['verify'], 'handoff'),
    ],
  }
}
export function templateInfo(id: string, graph: Blueprint, updated?: number): TemplateInfo {
  const { name, description, stages, agent, steps } = graph
  return {
    id,
    name,
    description,
    stages,
    agent,
    count: steps.length,
    writable: steps.filter(s => s.write || s.kind === 'test' || s.kind === 'build').length,
    updated,
  }
}
export function parseTemplate(raw: unknown): Blueprint {
  const parsed = blueprintSchema.safeParse(raw)
  if (!parsed.success)
    throw Error('模板格式有误，请检查 ' + (parsed.error.issues[0].path.join('.') || '文件格式或版本'))
  const graph = parsed.data
  if (new Set(graph.stages).size !== graph.stages.length) throw Error('阶段名称不能重复')
  if (graph.taskPhase !== undefined && graph.taskPhase >= graph.stages.length) throw Error('任务阶段不存在')
  const ids = new Map<string, Blueprint['steps'][number]>()
  for (const s of graph.steps) {
    if (s.kind === 'document') throw Error('附加文档由需求确认生成，不能直接导入')
    if (ids.has(s.id)) throw Error('节点编号重复')
    if (
      /^(?:future|root|portal|heading\d+|mid\d+|constructor|prototype|toString|valueOf|__.*)$/i.test(s.id) ||
      s.id in Object.prototype ||
      s.id.includes('__')
    )
      throw Error('模板中包含保留编号')
    if ((uniqueKinds.includes(s.kind) || uniqueKinds.includes(s.id as Kind)) && s.id !== s.kind)
      throw Error('特殊节点编号无效')
    if (s.phase >= graph.stages.length) throw Error('节点所属阶段不存在')
    if (s.write && !['custom', 'verify', 'test', 'build'].includes(s.kind))
      throw Error('此类型节点不允许写入')
    if (s.roles && s.kind !== 'plan') throw Error('只有动态拆分节点可配置任务分工')
    if (s.mode && s.kind !== 'custom') throw Error('只有通用 AI 节点可指定完成条件')
    if (new Set(s.deps).size !== s.deps.length) throw Error('重复的节点依赖')
    if (Object.keys(s.inputs ?? {}).some(k => !s.deps.includes(k))) throw Error('上下文设置必须关联前置节点')
    ids.set(s.id, s)
  }
  const seen = new Set<string>(),
    stack = new Set<string>()
  function visit(id: string) {
    if (stack.has(id)) throw Error('模板包含循环依赖')
    if (seen.has(id)) return
    const n = ids.get(id)
    if (!n) throw Error('模板引用了不存在的节点')
    stack.add(id)
    n.deps.forEach(visit)
    stack.delete(id)
    seen.add(id)
  }
  graph.steps.forEach(s => visit(s.id))
  return graph
}
// A plan expands separately for each project. Its runtime ticket nodes are not reusable inputs.
export function collapseTasks(w: Workflow) {
  const generated = new Map(w.steps.filter(s => s.ticket).map(s => [s.id, s]))
  const expand = (id: string, seen: Set<string>): string[] => {
    if (seen.has(id)) return []
    seen.add(id)
    const s = generated.get(id)
    return s ? s.deps.flatMap(d => expand(d, seen)) : [id]
  }
  return w.steps
    .filter(s => !s.ticket)
    .map(s => {
      const seen = new Set<string>()
      const inputs: NonNullable<typeof s.inputs> = {}
      const deps = s.deps.flatMap(d => {
        const base = expand(d, seen)
        if (s.inputs?.[d]) for (const key of base) inputs[key] = s.inputs[d]
        return base
      })
      return { ...s, deps, inputs: Object.keys(inputs).length ? inputs : undefined }
    })
}
// Extra repositories and requested deliverables belong to a single demand. Retain their
// reusable anchors, never the private paths, selected documents or synthetic edges.
function reusableNodes(w: Workflow) {
  const runtime = new Set(w.steps.filter(s => s.document || s.extraRoot).map(s => s.id))
  return collapseTasks(w)
    .filter(s => !runtime.has(s.id))
    .map(s => {
      const deps = s.deps.filter(d => !runtime.has(d))
      const inputs =
        s.inputs && Object.fromEntries(Object.entries(s.inputs).filter(([id]) => deps.includes(id)))
      return { ...s, deps, inputs: Object.keys(inputs ?? {}).length ? inputs : undefined }
    })
}
export function capture(w: Workflow, name: string, description: string): Blueprint {
  if (w.chat) throw Error('独立对话不能保存为流程编排。请打开一个需求。')
  return parseTemplate({
    format: 'tandem/v1',
    name,
    description,
    stages: w.stages ?? [...phases],
    taskPhase: w.taskPhase ?? (w.stages ? undefined : 2),
    steps: reusableNodes(w).map(
      ({
        id,
        kind,
        title,
        phase,
        deps,
        inputs,
        skill,
        prompt,
        mode,
        write,
        materials,
        bot,
        sourceId,
        profileId,
        sandbox,
        agent,
        model,
        position,
        roles,
      }) => ({
        id,
        kind,
        title,
        phase,
        deps,
        inputs,
        skill,
        prompt,
        mode,
        write,
        materials,
        bot,
        sourceId,
        profileId,
        sandbox,
        agent,
        model,
        position,
        roles,
      }),
    ),
  })
}
