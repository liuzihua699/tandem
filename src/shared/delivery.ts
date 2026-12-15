import { revisionText } from './resolution.ts'
import { change, inputDependents, latest, node, receives, stagesOf, summary } from './workflow.ts'
import type { Delivery, DeliveryRequest, DeliveryPreview, Workflow } from './types.ts'

export function deliver(
  source: Workflow,
  dest: Workflow,
  request: DeliveryRequest & { preview?: boolean; expected?: number },
): DeliveryPreview {
  const { id, revision, phase } = request
  if (source.chat || dest.chat) throw Error('独立对话不能接收或交付工作流产物')
  const step = node(source, id),
    result = latest(step)
  if (!result || step.status !== 'done' || step.stale || result.id !== revision)
    throw Error('只能交付当前已确认的产出版本，请刷新后再试')
  if (!stagesOf(dest)[phase]) throw Error('未找到接收阶段')
  if (request.expected !== undefined && dest.updated !== request.expected)
    throw Error('目标流程已变更，请再次确认交付范围')
  if (summary(dest).running || dest.auto) throw Error('接收流程仍在运行，请暂停并等待执行结束')
  const affected = inputDependents(dest, false, phase)
  if (source.id === dest.id && (step.phase === phase || affected.some(n => n.id === step.id)))
    throw Error('不能交给本阶段或会使来源结果过期的上游阶段')
  const previous = dest.materials.find(
    m => m.phase === phase && m.from?.flow === source.id && m.from.step === id,
  )
  if (previous?.from?.revision === result.id) throw Error('这个版本已经交付给该阶段')
  const content = revisionText(result, 'handoff')
  if (!content.trim() || content.length > 150000) throw Error('产出需为 1 到 15 万字符的正文')
  const info = {
    stage: stagesOf(dest)[phase],
    receivers: dest.steps.filter(n => receives(n, phase)).length,
    impacted: affected.filter(n => n.status !== 'idle').length,
    replaces: previous?.from?.version,
    updated: dest.updated,
  }
  if (request.preview) return info
  const from: Delivery = {
    flow: source.id,
    flowName: source.name,
    stage: stagesOf(source)[step.phase],
    step: id,
    title: step.title,
    revision: result.id,
    version: step.revisions.length,
    by: result.by,
    at: Date.now(),
  }
  if (previous) dest.materials = dest.materials.filter(m => m !== previous)
  change(dest, { type: 'material', name: step.title.slice(0, 75) + ' · v' + from.version, phase, content })
  const material = dest.materials.at(-1)!
  material.from = from
  ;(source.sent ??= []).push({
    ...from,
    target: dest.id,
    targetName: dest.name,
    targetStage: info.stage,
    material: material.id,
  })
  source.updated = Date.now()
  return info
}
