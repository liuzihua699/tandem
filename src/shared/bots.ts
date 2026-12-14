import type { Agent, Bot, Kind, Profile, Settings, Step, Workflow } from './types.ts'
import { names } from './types.ts'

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
export function resolvedBot(settings: Settings, b: Bot) {
  const agent = b.agent ?? settings.defaultAgent
  return { ...b, agent, model: b.model ?? (b.sandbox ? '' : settings.agents[agent].model) }
}
export const builtinBots = (settings: Settings) =>
  botList.map(b => resolvedBot(settings, settings.bots.find(v => v.id === b.id) ?? b))
export const allBots = (settings: Settings) => [
  ...settings.bots.filter(b => !isBuiltin(b)).map(b => resolvedBot(settings, b)),
  ...builtinBots(settings),
]
export function assignment(b: Bot | undefined, agent?: Agent, model?: string, sandbox?: string) {
  const provider = b?.agent ?? agent
  const box = b ? b.sandbox : sandbox
  const selected = b?.model ?? (b?.agent && agent && b.agent !== agent ? undefined : model)
  return {
    bot: b ? { ...b, agent: provider, model: selected } : undefined,
    agent: provider,
    model: selected,
    sandbox: box,
  }
}
type Choice = { bot?: Bot; agent?: Agent; model?: string; sandbox?: string }
export function bindNode(s: Step, settings: Settings, choice: Choice = s, legacy?: Agent) {
  if (s.merge) return
  const role = standardBot(s)
  const fromLibrary = settings.bots.find(b => b.id === role.id) ?? role
  const override = !!(choice.agent || choice.sandbox || legacy || choice.model)
  const selected = choice.bot
    ? assignment(choice.bot, choice.agent ?? legacy, choice.model).bot!
    : override
      ? { ...role, agent: choice.agent ?? legacy, model: choice.model, sandbox: choice.sandbox }
      : fromLibrary
  Object.assign(s, assignment(resolvedBot(settings, selected)))
}
export function botOwner(w: Workflow, s: Step) {
  const bot = botOf(s)
  const agent = bot.agent ?? s.agent ?? w.agent ?? 'codex'
  const model = bot.model || s.model
  return [bot.name, bot.profile, names[agent], bot.sandbox && '独立沙箱', model || 'CLI 默认模型']
    .filter(Boolean)
    .join(' · ')
}
export function botSummary(s: Step) {
  const { id, name, role, profile } = botOf(s)
  return { id, name, role, profile }
}
export const profileName = (p: Profile) =>
  p.name + ' · ' + names[p.agent] + (p.sandbox ? ' · 沙箱' : '') + ' / ' + (p.model || 'CLI 默认')
export function persona(s: Step) {
  const bot = botOf(s)
  return [
    '## 当前 Bot',
    JSON.stringify({ 名称: bot.name, 职责: bot.role, 角色指令: bot.instructions }),
    '角色仅指导当前节点的工作方式。节点的权限、交付格式与人工确认规则始终有效。',
  ].join('\n')
}
