import { defaultExecution, roleBot, type Choice } from './bots.ts'
import {
  names,
  modelSchema,
  roles,
  roleNames,
  type Roles,
  type Role,
  type Bot,
  type Settings,
  type Agent,
} from './types.ts'
import { sourceFor } from './sources.ts'

export type Execution = {
  agent: Agent
  model: string
  sandbox?: string
  sourceId?: string
  profileId?: string
  profile?: string
}
export function execution(lib: Settings, choice: Choice, role?: Bot): Execution {
  const selected = choice.bot?.agent ? choice.bot : choice
  const { agent, sandbox, model, sourceId, profileId } = selected
  if (!agent) return role ? execution(lib, { bot: roleBot(lib, role) }) : defaultExecution(lib)
  return {
    agent,
    model: model ?? (sandbox ? '' : lib.agents[agent].model),
    sandbox,
    sourceId,
    profileId,
    profile: choice.bot?.profile,
  }
}
export function sameExecution(a: Execution, b: Execution) {
  return (
    a.agent === b.agent &&
    a.model === b.model &&
    a.sandbox === b.sandbox &&
    a.sourceId === b.sourceId &&
    a.profileId === b.profileId
  )
}
type Edit =
  { agent: Agent } | { sandbox: string | undefined } | { sourceId: string | undefined } | { model: string }
export function selectExecution(lib: Settings, current: Execution, edit: Edit): Execution {
  if ('agent' in edit) return { agent: edit.agent, model: lib.agents[edit.agent].model }
  if ('sandbox' in edit) {
    const box = lib.sandboxes.find(b => b.id === edit.sandbox)
    if (edit.sandbox && !box) throw Error('沙箱不可用')
    const agent = box?.agent ?? current.agent
    return { agent, sandbox: box?.id, model: box ? '' : lib.agents[agent].model }
  }
  const { agent, sandbox } = current
  if ('model' in edit) return { agent, sandbox, model: edit.model, sourceId: current.sourceId }
  const sourceId = edit.sourceId
  const source = sourceFor(lib, sourceId, agent, sandbox)
  return { agent, sandbox, sourceId, model: source?.models[0] ?? (sandbox ? '' : lib.agents[agent].model) }
}
export function updateBinding(bot?: Bot, next?: Execution): Choice {
  const { agent, model, sandbox, sourceId, profileId, profile } = next ?? {}
  const fields = { agent, model, sandbox, sourceId, profileId }
  return { ...fields, bot: bot ? { ...bot, ...fields, profile } : undefined }
}
export function describeExecution(lib: Settings, choice: Choice) {
  const { agent, sandbox, sourceId, model } = execution(lib, choice)
  const env = sandbox
    ? lib.sandboxes.find(s => s.id === sandbox && s.agent === agent)?.name || '沙箱不可用'
    : '常规'
  const source = sourceId
    ? lib.sources.find(s => s.id === sourceId && s.agent === agent && s.sandbox === sandbox)?.name ||
      '来源不可用'
    : undefined
  return [names[agent], env, source, model || 'CLI 默认模型'].filter(Boolean).join(' · ')
}
export function problemWithChoice(lib: Settings, choice: Choice) {
  const { agent, sandbox, sourceId, model } = execution(lib, choice)
  if (sandbox && !lib.sandboxes.some(s => s.id === sandbox && s.agent === agent))
    return '沙箱已不可用，请重新选择运行环境。'
  if (!modelSchema.safeParse(model).success) return '请检查模型 ID，可直接从列表选择或填写不含空格的名称。'
  if (sourceId) {
    try {
      sourceFor(lib, sourceId, agent, sandbox)
    } catch (e) {
      return (e as Error).message
    }
    if (!model.trim()) return '指定来源后，请选择或输入模型 ID。'
  }
}
export function problemWithRoles(lib: Settings, assignments: Roles, active?: Set<Role | 'merge'>) {
  for (const role of roles) {
    const choice = assignments[role]
    if (!choice || (active && !active.has(role))) continue
    const problem = problemWithChoice(lib, choice)
    if (problem) return roleNames[role] + ' · ' + problem
  }
}
