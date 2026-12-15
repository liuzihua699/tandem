import type { Agent, Bot, Kind, Persona, Profile, Settings, Step, Workflow } from './types.ts'
import { names, defaults } from './types.ts'

function preset(id: string, name: string, role: string, instructions: string): Bot {
  return { id: 'builtin-' + id, name, role, instructions }
}
// Role definitions become concrete Bot snapshots before a task is scheduled.
export const builtins = {
  analysis: preset(
    'analysis',
    '需求分析',
    '需求分析师',
    '从实际材料区分事实、假设和待确认项，保留用户原本的边界。',
  ),
  spec: preset(
    'spec',
    '规格设计',
    '规格设计师',
    '把已确认的业务决定写成可观察的行为，指出冲突和未覆盖的边界。',
  ),
  plan: preset(
    'plan',
    'Plan',
    '实施规划师',
    '依据已确认范围规划最小交付单元，显式标注依赖、改动文件和验收覆盖。',
  ),
  test: preset(
    'test',
    '测试设计',
    '测试工程师',
    '优先复现会失败的行为，包含边界和回归场景，保留命令与结果。',
  ),
  build: preset('build', '开发', '软件工程师', '在授权范围内按验收条件最小化变更，验证结果并说明剩余风险。'),
  review: preset(
    'review',
    'CR',
    '独立代码审查员',
    '独立核查实际差异、遗漏与回归风险。为每个发现提供位置、证据和修复建议。',
  ),
  verify: preset(
    'verify',
    '验收验证',
    '质量工程师',
    '按条款核对实际行为，分别列出已验证、未验证和需要人工判断的事项。',
  ),
  general: preset('general', '通用助手', '工程助手', '围绕当前问题作答，说明证据和不确定之处。'),
}
export const botList = Object.values(builtins)
const byKind: Partial<Record<Kind, Bot>> = {
  read: builtins.analysis,
  repository: builtins.analysis,
  document: builtins.spec,
  ask: builtins.analysis,
  challenge: builtins.analysis,
  spec: builtins.spec,
  plan: builtins.plan,
  test: builtins.test,
  build: builtins.build,
  review: builtins.review,
  verify: builtins.verify,
  sign: builtins.spec,
  meeting: builtins.analysis,
  accept: builtins.verify,
}
export function standardBot(s: Pick<Step, 'kind' | 'skill'>): Bot {
  return (
    byKind[s.kind] ??
    (s.skill === 'code-review'
      ? builtins.review
      : s.skill === 'domain-modeling'
        ? builtins.analysis
        : builtins.general)
  )
}
export function botOf(s: Step) {
  return s.bot ?? standardBot(s)
}
export const isBuiltin = (b: Bot) => botList.some(p => p.id === b.id)
export function personas(settings: Settings): Persona[] {
  return [
    ...settings.personas.filter(p => !isBuiltin(p)),
    ...botList.map(b => settings.personas.find(p => p.id === b.id) ?? b),
  ]
}

export function withPersona(b: Bot, role?: Persona): Bot {
  if (!role) return { ...b, roleId: undefined }
  return { ...b, roleId: role.id, role: role.role, instructions: role.instructions, skill: role.skill }
}

export function builtinDefinitions(settings: Settings): Bot[] {
  return botList.map(
    b =>
      settings.bots.find(v => v.id === b.id) ??
      withPersona(b, settings.personas.find(p => p.id === b.id) ?? b),
  )
}

export function profileExecution(p: Profile) {
  return {
    agent: p.agent,
    model: p.model,
    sandbox: p.sandbox,
    profile: p.name,
    profileId: p.id,
    sourceId: p.sourceId,
  }
}
export function defaultExecution(settings: Settings) {
  if (settings.defaultProfileId) {
    const p = settings.profiles.find(v => v.id === settings.defaultProfileId)
    if (!p) throw Error('工作台默认方案已失效，请重新选择。')
    return profileExecution(p)
  }
  return { agent: settings.defaultAgent, model: settings.agents[settings.defaultAgent].model }
}

export function linkedLibrary(settings: Settings): Settings {
  const cards = personas(settings)
  if (new Set(cards.map(r => r.name.toLowerCase())).size !== cards.length) throw Error('角色名称不能重复')
  if (settings.defaultProfileId && !settings.profiles.some(p => p.id === settings.defaultProfileId))
    throw Error('请选择有效的工作台默认方案。')
  const bots = settings.bots.map(b => {
    const card = cards.find(p => p.id === b.roleId)
    if (b.roleId && !card) throw Error('请先更换「' + b.name + '」关联的角色。')
    const role = card ? withPersona(b, card) : b
    const profile = settings.profiles.find(p => p.id === b.profileId)
    if (b.profileId && !profile) throw Error('请先更换「' + b.name + '」关联的执行器方案。')
    if (profile) return { ...role, ...profileExecution(profile) }
    if (!b.agent && (b.sandbox || b.model || b.sourceId))
      throw Error('跟随默认方案的 Bot 不能单独指定沙箱或模型。')
    return role
  })
  return { ...settings, bots }
}

// Resolve a library definition exactly once, at assignment. Persist only concrete snapshots on work.
export function resolvedBot(settings: Settings, b: Bot) {
  const card = b.roleId ? personas(settings).find(p => p.id === b.roleId) : undefined
  if (b.roleId && !card) throw Error('找不到关联角色，请重新配置 Bot。')
  const role = card ? withPersona(b, card) : b
  const profile = b.profileId && settings.profiles.find(p => p.id === b.profileId)
  if (profile) return { ...role, ...profileExecution(profile) }
  if (!b.agent) return { ...role, ...defaultExecution(settings) }
  return { ...role, agent: b.agent, model: b.model ?? (b.sandbox ? '' : settings.agents[b.agent].model) }
}
export function roleBot(settings: Settings, role: Bot) {
  return resolvedBot(settings, builtinDefinitions(settings).find(b => b.id === role.id) ?? role)
}
export const builtinBots = (settings: Settings) =>
  builtinDefinitions(settings).map(b => resolvedBot(settings, b))
export const allBots = (settings: Settings) => [
  ...settings.bots.filter(b => !isBuiltin(b)).map(b => resolvedBot(settings, b)),
  ...builtinBots(settings),
]
export function assignment(
  b: Bot | undefined,
  agent?: Agent,
  model?: string,
  sandbox?: string,
  sourceId?: string,
  profileId?: string,
) {
  const provider = b?.agent ?? agent
  const box = b ? b.sandbox : sandbox
  const selected = b?.model ?? (b?.agent && agent && b.agent !== agent ? undefined : model)
  return {
    bot: b ? { ...b, agent: provider, model: selected } : undefined,
    agent: provider,
    model: selected,
    sandbox: box,
    sourceId: b ? b.sourceId : sourceId,
    profileId: b ? b.profileId : profileId,
  }
}
export type Choice = {
  bot?: Bot
  agent?: Agent
  model?: string
  sandbox?: string
  sourceId?: string
  profileId?: string
}
export function bindNode(s: Step, settings: Settings, choice: Choice = s, legacy?: Agent) {
  if (s.merge) return
  const override = !!(
    choice.agent ||
    choice.sandbox ||
    legacy ||
    choice.model ||
    choice.sourceId ||
    choice.profileId
  )
  const selected = choice.bot ?? roleBot(settings, standardBot(s))
  if (!choice.bot && !override) {
    Object.assign(s, assignment(selected))
    return
  }
  const direct = choice.bot
    ? assignment(choice.bot, choice.agent ?? legacy, choice.model).bot!
    : {
        ...selected,
        agent: choice.agent ?? legacy,
        model: choice.model,
        sandbox: choice.sandbox,
        sourceId: choice.sourceId,
        profileId: choice.profileId,
        profile: settings.profiles.find(p => p.id === choice.profileId)?.name,
      }
  // Never re-resolve saved role or model snapshots through a newer library entry.
  const snapshot = direct.agent
    ? { ...direct, model: direct.model ?? (direct.sandbox ? '' : settings.agents[direct.agent].model) }
    : resolvedBot(settings, direct)
  Object.assign(s, assignment(snapshot))
}
export function botOwner(w: Workflow, s: Step) {
  const bot = botOf(s)
  const agent = bot.agent ?? s.agent ?? w.agent ?? defaults.defaultAgent
  const model = bot.model || s.model
  return [bot.name, bot.profile, names[agent], bot.sandbox && '独立沙箱', model || 'CLI 默认模型']
    .filter(Boolean)
    .join(' · ')
}
export function botSummary(s: Step) {
  const { id, name, role, profile } = botOf(s)
  return { id, name, role, profile }
}
export function persona(s: Step) {
  const bot = botOf(s)
  return [
    '## 当前 Bot',
    JSON.stringify({ 名称: bot.name, 职责: bot.role, 角色指令: bot.instructions }),
    '角色仅指导当前节点的工作方式。节点的权限、交付格式与人工确认规则始终有效。',
  ].join('\n')
}
