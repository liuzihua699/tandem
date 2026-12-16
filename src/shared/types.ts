import { updateActions, type UpdateState } from './updates.ts'
import { issueCommand } from './issues.ts'
import { z } from 'zod'
import { sourceProblem } from './sources.ts'
import { grantSchema, registrationSchema, readerSchema, uniqueReaderDomains } from './mcp.ts'

export const agents = ['codex', 'claude', 'pi', 'dsh', 'gemini', 'opencode', 'qwen', 'copilot'] as const
export const names = {
  codex: 'Codex',
  claude: 'Claude Code',
  pi: 'Pi',
  dsh: 'DSH',
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
  qwen: 'Qwen Code',
  copilot: 'GitHub Copilot CLI',
  demo: '本地演练',
}
export type Agent = (typeof agents)[number]
export type Runner = Agent | 'demo'
export const skills = [
  'grill-with-docs',
  'grilling',
  'grill-me',
  'domain-modeling',
  'to-spec',
  'to-tickets',
  'tdd',
  'implement',
  'code-review',
  'codebase-design',
  'diagnosing-bugs',
  'handoff',
  'prototype',
  'ask-matt',
] as const
export type Skill = (typeof skills)[number]
export const phases = ['需求对齐', '需求拆分', '开发任务', '交付验收'] as const
export type Phase = number
export const maxStages = 24
export const phaseSchema = z
  .int()
  .min(0)
  .max(maxStages - 1)
const stageName = z.string().trim().min(1).max(40)
const id = z.string().regex(/^[a-z0-9_-]{1,96}$/i)
const label = z.string().trim().min(1).max(90)
const text = z.string().max(150000)
const path = z
  .string()
  .max(2048)
  .refine(t => !/[\0\r\n]/.test(t), '路径错误')
const model = z
  .string()
  .trim()
  .max(140)
  .regex(/^(?:[\p{L}\d][\p{L}\d.:\+_/@#-]*)?$/u, '模型 ID 格式不正确')
export const modelSchema = model
const point = z.object({
  x: z.number().finite().min(-100000).max(100000),
  y: z.number().finite().min(-100000).max(100000),
})
export const agentSchema = z.enum(agents)
const sandboxId = z.uuid()
const sandbox = sandboxId.optional()
const sourceId = z.uuid().optional()
const routeRefs = { sourceId, profileId: id.optional() }
export const modelSourceSchema = z
  .strictObject({
    id: z.uuid(),
    name: label,
    agent: agentSchema,
    sandbox,
    mode: z.enum(['provider', 'profile', 'gateway']),
    target: z.string().trim().min(1).max(512),
    models: z
      .array(model.min(1))
      .min(1)
      .max(200)
      .refine(ids => new Set(ids).size === ids.length, '模型 ID 不能重复'),
  })
  .superRefine((s, ctx) => {
    const message = sourceProblem(s)
    if (message) ctx.addIssue({ code: 'custom', message, path: ['target'] })
  })
const binding = {
  agent: agentSchema.optional(),
  model: model.optional(),
  profile: label.optional(),
  ...routeRefs,
  sandbox,
}
export const personaSchema = z.strictObject({
  id,
  name: label,
  role: label,
  instructions: z.string().trim().max(16000),
  skill: z.enum(skills).optional(),
})
export type Persona = z.infer<typeof personaSchema>
export const botSchema = personaSchema.extend({ roleId: id.optional(), ...binding })
export type Bot = z.infer<typeof botSchema>
export type ModelSource = z.infer<typeof modelSourceSchema>
export const profileSchema = z.strictObject({ id, name: label, agent: agentSchema, model, sandbox, sourceId })

export type Profile = z.infer<typeof profileSchema>
const chooser = {
  ...routeRefs,
  bot: botSchema.optional(),
  agent: agentSchema.optional(),
  model: model.optional(),
  sandbox,
}
export const chatInputSchema = z.object({
  ...chooser,
  agent: agentSchema,
  root: path,
  write: z.boolean().optional(),
})
export type ChatInput = z.infer<typeof chatInputSchema>
export const configSchema = z.object({
  host: z.enum(['auto', 'native', 'wsl']),
  executable: path,
  model,
  distro: z
    .string()
    .max(64)
    .regex(/^(?:[\w][\w. -]*)?$/),
})
export type AgentConfig = z.infer<typeof configSchema>
const freshConfig = (): AgentConfig => ({ host: 'auto', executable: '', model: '', distro: '' })
const byAgent = Object.fromEntries(agents.map(a => [a, configSchema.default(freshConfig)])) as Record<
  Agent,
  z.ZodDefault<typeof configSchema>
>
const uniqueNames = (rows: { id: string; name: string }[]) =>
  new Set(rows.map(v => v.id)).size === rows.length &&
  new Set(rows.map(v => v.name.toLowerCase())).size === rows.length
export const webUrl = z
  .string()
  .trim()
  .max(4096)
  .refine(v => {
    try {
      const u = new URL(v)
      return (
        /^https?:\/\//i.test(v) &&
        /^https?:$/.test(u.protocol) &&
        !!u.hostname &&
        !u.username &&
        !u.password &&
        !/[\0\r\n\\]/.test(v)
      )
    } catch {
      return false
    }
  }, '请输入完整的 HTTP 或 HTTPS 地址，链接中不能带用户名或密码')
const serverSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{1,48}$/),
  url: webUrl.refine(v => {
    if (!URL.canParse(v)) return false
    const u = new URL(v)
    return (
      !u.hash &&
      !u.search &&
      (u.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
    )
  }, 'MCP 请使用 HTTPS 或本机回环地址，禁止参数和令牌'),
})
export const localSkillSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(90)
    .regex(/^[^\r\n\0]+$/),
  content: z
    .string()
    .trim()
    .min(1)
    .max(16000)
    .refine(text => !text.includes('\0')),
})
export type LocalSkill = z.infer<typeof localSkillSchema>
export const sandboxSchema = z
  .strictObject({
    id: sandboxId,
    name: label,
    agent: agentSchema,
    localSkills: z
      .array(localSkillSchema)
      .max(8)
      .refine(v => new Set(v.map(s => s.name.toLowerCase())).size === v.length)
      .optional(),
    skills: z
      .array(z.enum(skills))
      .max(skills.length)
      .refine(v => new Set(v).size === v.length),
    grants: z.array(grantSchema).max(12).optional(),
    reviewMcp: z.literal(true).optional(),
    servers: z
      .array(serverSchema)
      .max(12)
      .refine(v => new Set(v.map(s => s.name.toLowerCase())).size === v.length),
  })
  .refine(
    v => v.agent === 'codex' || (!v.servers.length && !v.grants?.length && !v.reviewMcp),
    '内置 MCP 管理仅支持 Codex',
  )
  .refine(v => {
    const items = [...v.servers, ...(v.grants ?? [])]
    return (
      items.length <= 12 &&
      new Set(items.map(s => s.name.toLowerCase())).size === items.length &&
      new Set(v.grants?.map(s => s.id)).size === (v.grants?.length ?? 0)
    )
  }, '同一沙箱最多 12 个服务，来源和名称不能重复。')
  .refine(v => uniqueReaderDomains(v.grants), '链接读取工具的域名不能重复，最多保留一个默认工具。')
export type Sandbox = z.infer<typeof sandboxSchema>
export const settingsSchema = z.object({
  agents: z.object(byAgent),
  sandboxes: z.array(sandboxSchema).max(32).refine(uniqueNames, '沙箱名称不能重复').default([]),
  profiles: z.array(profileSchema).max(100).refine(uniqueNames, '执行器名称不能重复').default([]),
  bots: z.array(botSchema).max(150).refine(uniqueNames, 'Bot 名称不能重复').default([]),
  sources: z.array(modelSourceSchema).max(128).refine(uniqueNames, '模型来源名称不能重复').default([]),
  personas: z.array(personaSchema).max(150).refine(uniqueNames, '角色名称不能重复').default([]),
  defaultProfileId: id.optional(),
  defaultAgent: agentSchema,
  concurrency: z.int().min(1).max(5),
  automaticUpdates: z.boolean().optional(),
  theme: z.enum(['light', 'dark', 'system']),
  timeout: z.int().min(1).max(240),
})
export type Settings = z.infer<typeof settingsSchema>
export const defaults: Settings = {
  sandboxes: [],
  profiles: [],
  personas: [],
  sources: [],
  bots: [],
  agents: Object.fromEntries(
    agents.map(a => [a, { host: 'auto', executable: '', model: '', distro: '' }]),
  ) as Settings['agents'],
  defaultAgent: 'codex',
  concurrency: 2,
  theme: 'light',
  timeout: 35,
}
export type Probe = {
  agent: Agent
  ok: boolean
  host: 'wsl' | 'native'
  version: string
  path: string
  error?: string
  distro?: string
  dshPermissionFlags?: boolean
}
const repositories = z.array(path.min(1)).max(15).optional()
export const inputSchema = z.object({
  name: label,
  goal: text,
  root: path.min(1),
  repositories,
  autoResolve: z.boolean().optional(),
  autoConsult: z.boolean().optional(),
})
// Only the 1.x reader and old test fixtures may still supply the former flow-level default.
export type ProjectInput = z.infer<typeof inputSchema> & { agent?: Agent }
export const documentSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(54)
    .regex(/^[^\r\n\0]+$/),
  brief: z.string().trim().max(2400),
})
const documents = z.array(documentSchema).max(15)
export type DocumentSpec = z.infer<typeof documentSchema>
export const ticketSchema = z.object({
  id: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,18}$/, '任务编号必须以字母开头'),
  title: label,
  brief: z.string().trim().min(1).max(6400),
  criteria: z.array(z.string().trim().min(1).max(1200)).min(1).max(20),
  after: z.array(id).max(32).default([]),
  ...routeRefs,
  sandbox,
  bot: botSchema.optional(),
  agent: agentSchema.optional(),
  model: model.optional(),
  strategy: z.enum(['delivery', 'reviewed', 'implementation', 'research', 'validation']).optional(),
  covers: z.array(z.int().min(1).max(10000)).max(500).optional(),
  files: z.array(z.string().trim().min(1).max(350)).max(100).optional(),
})
export const ticketsSchema = z.array(ticketSchema).min(1).max(32)
export type Ticket = z.infer<typeof ticketSchema>
export const kinds = [
  'custom',
  'manual',
  'read',
  'repository',
  'meeting',
  'ask',
  'challenge',
  'spec',
  'document',
  'sign',
  'plan',
  'test',
  'build',
  'review',
  'verify',
  'accept',
] as const
export type Kind = (typeof kinds)[number]
const modeSchema = z.enum(['confirm', 'auto', 'check'])
const passSchema = z.enum(['result', 'history', 'order'])
export type Pass = z.infer<typeof passSchema>
export type Mode = z.infer<typeof modeSchema>
export const roles = ['test', 'build', 'review', 'research', 'verify'] as const
export type Role = (typeof roles)[number]
export const roleNames: Record<Role, string> = {
  test: '失败测试',
  build: '实现与自测',
  review: '审查与复核',
  research: '只读调研',
  verify: '独立验证',
}
const rolesSchema = z.partialRecord(z.enum(roles), z.strictObject({ ...chooser, agent: agentSchema }))
export type Roles = z.infer<typeof rolesSchema>
const nodeOptions = {
  roles: rolesSchema.optional(),
  title: label,
  prompt: text,
  skill: z.enum(skills).optional(),
  write: z.boolean().optional(),
  mode: modeSchema.optional(),
  materials: z.boolean().optional(),
}
export const blueprintSchema = z.strictObject({
  format: z.literal('tandem/v1'),
  name: label,
  description: z.string().trim().max(360),
  stages: z.array(stageName).min(1).max(maxStages),
  taskPhase: phaseSchema.optional(),
  agent: agentSchema.optional(),
  steps: z
    .array(
      z.strictObject({
        ...nodeOptions,
        id,
        kind: z.enum(kinds),
        phase: phaseSchema,
        deps: z.array(id).max(180),
        ...routeRefs,
        sandbox,
        bot: botSchema.optional(),
        agent: agentSchema.optional(),
        model: model.optional(),
        inputs: z.record(id, passSchema).optional(),
        position: point.optional(),
      }),
    )
    .max(180),
})
export type Blueprint = z.infer<typeof blueprintSchema>
export type TemplateInfo = Pick<Blueprint, 'name' | 'description' | 'stages' | 'agent'> & {
  id: string
  count: number
  writable: number
  updated?: number
}
export type Status = 'idle' | 'running' | 'waiting' | 'done' | 'error' | 'cancelled'
export type Message = {
  id: string
  role: 'human' | 'ai' | 'notice'
  text: string
  at: number
  agent?: Runner
  runId?: string
}
export type Revision = {
  /** Tree verified by the host. Never accepted from an agent report. */
  releaseTree?: string
  verified?: Record<number, { note: string; at: number }>
  report?: import('./resolution.ts').Resolution
  id: string
  content: string
  at: number
  by: Runner | 'human'
  runId?: string
}
export type Step = {
  sourceId?: string
  profileId?: string
  sandbox?: string
  extraRoot?: string
  document?: DocumentSpec
  bot?: Bot
  roles?: Roles
  id: string
  title: string
  kind: Kind
  phase: Phase
  deps: string[]
  inputs?: Record<string, Pass>
  skill?: Skill
  agent?: Agent
  model?: string
  prompt: string
  ticket?: string
  space?: string
  merge?: boolean
  proofIssue?: string
  reviewed?: string
  reworks?: number
  required?: string[]
  instanceId?: string
  position?: { x: number; y: number }
  write?: boolean
  mode?: Mode
  materials?: boolean
  messages: Message[]
  revisions: Revision[]
  status: Status
  runId?: string
  stale?: boolean
  feedback?: string
  startIndex: number
  updated: number
  lastError?: string
  links?: string[]
}
export type Delivery = {
  flow: string
  flowName: string
  stage: string
  step: string
  title: string
  revision: string
  version: number
  by: Runner | 'human'
  at: number
}
export type Material = {
  url?: string
  sourceType?: 'link' | 'web' | 'paste'
  id: string
  name: string
  content: string
  at: number
  phase?: Phase
  from?: Delivery
}
export type Sent = Delivery & { target: string; targetName: string; targetStage: string; material: string }
export type DeliveryRequest = { flow: string; id: string; revision: string; target: string; phase: number }
export type DeliveryPreview = {
  stage: string
  impacted: number
  receivers: number
  replaces?: number
  updated: number
}
export type Exchange = {
  followUpOf?: string
  revision?: boolean
  id: string
  from: string
  to: string
  fromTitle: string
  toTitle: string
  fromInstance?: string
  toInstance?: string
  agent: Runner
  model: string
  question: string
  attachment?: number
  reply?: string
  status: RunInfo['status']
  at: number
  error?: string
}
const materialFields = {
  name: label,
  content: text.min(1),
  url: webUrl.optional(),
  sourceType: z.enum(['link', 'web', 'paste']).optional(),
}
const materialsSchema = z.array(z.object(materialFields)).max(101)
export type Source = z.infer<typeof materialsSchema>[number]
export type Workflow = ProjectInput & {
  issueRoom?: boolean
  issue?: number
  archivedAt?: number
  chat?: { bound: boolean }
  id: string
  created: number
  updated: number
  demo: boolean
  demoScenario?: 'parallel'
  stages?: string[]
  taskPhase?: Phase
  origin?: string
  sent?: Sent[]
  exchanges?: Exchange[]
  steps: Step[]
  materials: Material[]
  tickets: Ticket[]
  isolated?: boolean
  requireToolTrace?: boolean
  reworkLimit?: number
  signed?: string
  signedDocuments?: Record<string, string>
  checks: string[]
  archived: Step[]
  auto: boolean
  writeAllowed: boolean
}
export type Summary = {
  issueRoom?: boolean
  issue?: number
  attentionLabel?: string
  archivedAt?: number
  chat?: boolean
  stage?: string
  current?: string
  currentId?: string
  state?: 'running' | 'attention' | 'failed' | 'ready' | 'done'
  owner?: string
  id: string
  name: string
  root: string
  updated: number
  total: number
  done: number
  running: number
  demo: boolean
  auto: boolean
  stages?: readonly string[]
}
export const actionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('stages'),
    stages: z
      .array(z.object({ name: stageName, from: phaseSchema.optional() }))
      .min(1)
      .max(maxStages),
    taskPhase: phaseSchema.optional(),
  }),
  z.object({ type: z.literal('approve'), id, text: text.optional(), documents: documents.optional() }),
  z.object({ type: z.literal('documents'), documents }),
  z.object({ type: z.literal('save'), id, text }),
  z.object({
    type: z.literal('releaseCheck'),
    key: id,
    note: z
      .string()
      .trim()
      .min(1)
      .max(400)
      .regex(/^[^\r\n\0]+$/)
      .nullable(),
  }),
  z.object({ type: z.literal('check'), key: z.string().max(2000), value: z.boolean() }),
  z.object({
    type: z.literal('plan'),
    tickets: ticketsSchema,
    roles: rolesSchema.optional(),
    requireToolTrace: z.boolean().optional(),
    isolated: z.boolean().optional(),
    reworkLimit: z.int().min(0).max(2).optional(),
  }),
  z.object({ type: z.literal('bundleTests'), plan: id, ids: z.array(id).min(1).max(32) }),
  z.object({ type: z.literal('refreshSpace'), id }),
  z.object({ type: z.literal('reopen'), id, text: text.optional() }),
  z.object({ type: z.literal('feedback'), id, target: id, text: text.min(1) }),
  z.object({
    type: z.literal('project'),
    name: label,
    goal: text,
    repositories,
    autoResolve: z.boolean().optional(),
    autoConsult: z.boolean().optional(),
  }),
  z.object({ type: z.literal('material'), ...materialFields, phase: phaseSchema.optional() }),
  z.object({ type: z.literal('materials'), items: materialsSchema.min(1), phase: phaseSchema.optional() }),
  z.strictObject({ type: z.literal('attachDocument'), id, url: webUrl, content: text.min(1) }),
  z.object({ type: z.literal('removeMaterial'), id }),
  z.object({
    type: z.literal('layout'),
    positions: z.record(id, point).nullable(),
    phase: phaseSchema.optional(),
  }),
  z.object({
    type: z.literal('assign'),
    ...routeRefs,
    id,
    sandbox,
    bot: botSchema.optional(),
    agent: agentSchema.optional(),
    model: model.optional(),
    sameKind: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('configure'),
    id,
    ...nodeOptions,
    materials: z.boolean().nullish(),
    phase: phaseSchema.optional(),
    kind: z.enum(['manual', 'custom']).optional(),
  }),
  z.object({ type: z.literal('connect'), from: id, to: id, remove: z.boolean().optional() }),
  z.object({ type: z.literal('route'), from: id, to: id, pass: passSchema }),
  z.object({
    type: z.literal('add'),
    ...routeRefs,
    sandbox,
    bot: botSchema.optional(),
    ...nodeOptions,
    kind: z.enum(kinds).optional(),
    phase: phaseSchema,
    after: id.optional(),
    model: model.optional(),
    agent: agentSchema.optional(),
  }),
  z.object({ type: z.literal('remove'), id, reconnect: z.boolean().optional() }),
  z.object({ type: z.literal('write'), allow: z.boolean() }),
  z.object({ type: z.literal('auto'), enabled: z.boolean() }),
])
export type Action = z.infer<typeof actionSchema>
export type EndStatus = 'success' | 'error' | 'cancelled'
export type Result = { status: EndStatus; text: string; error?: string }
export type EventKind =
  'status' | 'tool' | 'result' | 'file' | 'output' | 'error' | 'usage' | 'warning' | 'session' | 'git'
export type ChangedFile = { path: string; before: string; after: string; stamp?: string }
export type Preview = { title: string; content: string; changedAgain: boolean; diff: boolean }
export type Trace = {
  usageScope?: 'step' | 'run'
  model?: string
  kind: EventKind
  title: string
  detail?: string
  at: number
  link?: string
  files?: ChangedFile[]
}
export type RunInfo = {
  sourceName?: string
  sourceId?: string
  followUpOf?: string
  sandbox?: string
  bot?: Pick<Bot, 'id' | 'name' | 'role' | 'profile'>
  id: string
  flow: string
  node: string
  title: string
  agent: Runner
  host: string
  workspace?: string
  evidence?: { tools: number; results: number; changes: number; commands: number }
  model: string
  start: number
  end?: number
  status: EndStatus | 'running'
  command: string
  error?: string
  session?: string
  version?: string
}
export type Run = RunInfo & { prompt: string; events: Trace[] }
export type Snapshot = {
  archives: Summary[]
  chats: Summary[]
  flow?: Workflow
  templates: TemplateInfo[]
  defaultTemplate: string
  summaries: Summary[]
  settings: Settings
  probes: Partial<Record<Agent, Probe>>
  runs: RunInfo[]
}
export type Notice =
  | { kind: 'updates'; state: UpdateState }
  | { kind: 'refresh'; flow?: string }
  | { kind: 'trace'; flow: string; node: string; runId: string; event: Trace }
export const requestSchema = z.discriminatedUnion('cmd', [
  z.strictObject({ cmd: z.literal('updates'), op: z.enum(updateActions) }),
  z.strictObject({ cmd: z.literal('issues'), action: issueCommand }),
  z.strictObject({ cmd: z.literal('usage'), flow: id.optional() }),
  z.strictObject({ cmd: z.literal('discoverMcp') }),
  z.strictObject({ cmd: z.literal('checkMcp'), server: registrationSchema }),
  z.strictObject({ cmd: z.literal('readMcp'), server: registrationSchema, rule: readerSchema, url: webUrl }),
  z.object({ cmd: z.literal('readUrl'), url: webUrl }),
  z.object({ cmd: z.literal('installSandbox'), value: sandboxSchema }),
  z.object({
    cmd: z.literal('sandbox'),
    id: sandboxId,
    op: z.enum(['check', 'configure', 'folder', 'models']),
  }),
  z.object({ cmd: z.literal('exportDocuments'), flow: id }),
  z.object({ cmd: z.literal('newChat'), data: chatInputSchema }),
  z.object({ cmd: z.literal('renameChat'), flow: id, name: label }),
  z.object({
    cmd: z.literal('installAgent'),
    agent: agentSchema,
    host: z.enum(['native', 'wsl']),
    distro: configSchema.shape.distro,
  }),
  z.object({ cmd: z.literal('sourceGuide'), agent: agentSchema }),
  z.object({ cmd: z.literal('agentGuide'), agent: agentSchema }),
  z.object({ cmd: z.literal('nodeGuide') }),
  z.object({
    cmd: z.literal('configureAgent'),
    agent: agentSchema,
    value: configSchema,
    flow: id.optional(),
  }),
  z.object({ cmd: z.literal('models'), agent: agentSchema, value: configSchema.optional() }),
  z.object({ cmd: z.literal('mergePreview'), flow: id, id }),
  z.object({ cmd: z.literal('merge'), flow: id, id, digest: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ cmd: z.literal('openSpace'), flow: id, id }),
  z.object({ cmd: z.literal('boot'), flow: id.optional(), background: z.boolean().optional() }),
  z.object({
    cmd: z.literal('new'),
    data: inputSchema,
    materials: materialsSchema.optional(),
    template: id.optional(),
  }),
  z.object({
    cmd: z.literal('saveTemplate'),
    flow: id,
    id: id.optional(),
    name: label,
    description: z.string().trim().max(360),
  }),
  z.object({ cmd: z.literal('template'), id }),
  z.object({ cmd: z.literal('deleteTemplate'), id }),
  z.object({ cmd: z.literal('defaultTemplate'), id }),
  z.object({ cmd: z.literal('exportTemplate'), id }),
  z.object({ cmd: z.literal('importTemplate') }),
  z.object({ cmd: z.literal('saveBlueprint'), graph: blueprintSchema, id: id.optional() }),
  z.object({ cmd: z.literal('archive'), flow: id }),
  z.object({ cmd: z.literal('readArchive'), flow: id }),
  z.object({ cmd: z.literal('restore'), flow: id }),
  z.object({ cmd: z.literal('delete'), flow: id }),
  z.object({ cmd: z.literal('change'), flow: id, data: actionSchema }),
  z.object({ cmd: z.literal('run'), flow: id, id, text, consultRevision: id.optional() }),
  z.object({
    cmd: z.literal('consult'),
    flow: id,
    id,
    to: id,
    question: text.trim().min(1),
    attach: z.boolean(),
  }),
  z.object({
    cmd: z.literal('deliver'),
    flow: id,
    id,
    revision: id,
    target: id,
    phase: phaseSchema,
    preview: z.boolean().optional(),
    expected: z.number().optional(),
  }),
  z.object({ cmd: z.literal('stop'), flow: id, id: id.optional(), runId: id.optional() }),
  z.object({ cmd: z.literal('runInfo'), id }),
  z.object({ cmd: z.literal('inspectFile'), id, index: z.int().min(0).max(5000) }),
  z.object({ cmd: z.literal('prompt'), flow: id, id, text }),
  z.object({ cmd: z.literal('skill'), skill: z.enum(skills) }),
  z.object({
    cmd: z.literal('saveSettings'),
    value: settingsSchema,
    credential: z
      .strictObject({
        id: z.uuid(),
        secret: z
          .string()
          .trim()
          .regex(/^[\x21-\x7e]{8,4096}$/, '密钥需为 8 至 4096 个非空白字符'),
      })
      .optional(),
  }),
  z.object({ cmd: z.literal('modelCatalog'), agent: agentSchema, sandbox }),
  z.object({ cmd: z.literal('probe'), agent: agentSchema, value: configSchema.optional() }),
  z.object({ cmd: z.literal('pick'), kind: z.enum(['folder', 'documents', 'executable']) }),
  z.object({ cmd: z.literal('export'), flow: id, id: id.optional(), history: z.boolean().optional() }),
  z.object({ cmd: z.literal('open'), what: z.enum(['data', 'project', 'skills']), flow: id.optional() }),
  z.object({ cmd: z.literal('window'), op: z.enum(['minimize', 'maximize', 'close', 'maximized']) }),
])
export type Request = z.infer<typeof requestSchema>
export type MergePreview = {
  digest: string
  content: string
  files: string[]
  root: string
  conflict?: string
}
export type Desktop = {
  invoke: <T>(request: Request) => Promise<T>
  listen: (callback: (notice: Notice) => void) => () => void
}
