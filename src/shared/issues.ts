import type { Bot, Message } from './types.ts'
import type { ReleaseSetting } from './version.ts'
import { z } from 'zod'
import { suggestionSchema, type ReleaseReview } from './issue-release.ts'
import { releaseLevels } from './version.ts'
export const repository = 'liuzihua699/tandem'
export const projectURL = 'https://github.com/' + repository
export type Viewer = { login: string; id: number; base: string; write: boolean }
export type Issue = {
  number: number
  title: string
  body: string
  state: 'open' | 'closed'
  author: string
  assignees: string[]
  labels: string[]
  updated: string
}

export const proposalSchema = z.strictObject({
  title: z
    .string()
    .trim()
    .min(1)
    .max(180)
    .regex(/^[^\r\n\0]+$/),
  body: z.string().trim().min(1).max(24000),
})
export type Proposal = z.infer<typeof proposalSchema>
const line = z.string().trim().min(1).max(1200)
const briefSchema = z.strictObject({
  release: suggestionSchema.optional(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(72)
    .regex(/^[^\r\n\0]+$/),
  goal: z.string().trim().min(1).max(4000),
  scope: z.array(line).min(1).max(20),
  criteria: z.array(line).min(1).max(20),
  questions: z.array(line).max(15).default([]),
})
export type Brief = z.infer<typeof briefSchema>
function extract<T>(value: string, shape: z.ZodType<T>) {
  const raw = value.trim().match(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i)?.[1] ?? value
  try {
    return shape.parse(JSON.parse(raw))
  } catch {
    throw Error('Bot 返回的格式不完整，未执行下一步。请重新整理或换一个 Bot。')
  }
}
export const parseProposal = (value: string) => extract(value, proposalSchema)
export const parseBrief = (value: string) => extract(value, briefSchema)
export const marker = (id: string) => '<!-- tandem-issue:' + z.uuid().parse(id) + ' -->'
export function publicText(value: string) {
  if (/[\0\x01-\x08\x0b\x0c\x0e-\x1f\u202a-\u202e\u2066-\u2069]/.test(value))
    throw Error('内容中存在不可见的控制字符，已阻止公开。')
  if (/<!--\s*tandem-issue:/i.test(value)) throw Error('请移除正文中的内部关联标记。')
  if (
    /(?:\bgh[pousr]_[\w]{24,}|\bgithub_pat_[\w]{20,}|\bsk-[\w-]{18,}|-----BEGIN [\w ]*PRIVATE KEY-----|https?:\/\/[^\/\s]+@|authorization\s*:\s*(?:Bearer|Basic)\s+\S+|(?:api[_-]?key|access[_-]?token|authorization|password|client[_-]?secret)["']?\s*[:=]\s*["']?[a-z0-9_\-./+]{7,}|[A-Z]:[\\/]Users[\\/]|\/(?:Users|home)\/[^/\s]+\/)/i.test(
      value,
    )
  )
    throw Error('疑似包含密钥、个人目录或登录信息，已阻止公开。请脱敏后再试。')
}

export type Discussion = {
  id: string
  author: Bot
  created: number
  updated: number
  proposal?: Proposal
  published?: number
  pending?: { login: string; viewerId: number; sent: number; checked?: boolean }
  error?: string
}
export type IssueLink = {
  number: number
  actor: Viewer
  bot: Bot
  claimedAt: number
  source: Issue
  room?: string
  brief?: Brief
  project?: IssueProject
  flow?: string
  submission?: PullIntent
  pull?: PullInfo
  error?: string
}
export type Records = {
  links: IssueLink[]
  viewer?: Viewer
  synced?: number
  items: Issue[]
  discussions: Discussion[]
}
export type DeskView = Omit<Records, 'discussions'> & {
  discussions: Array<Discussion & { messages: Message[]; run?: string }>
  pending: Record<string, string>
}

export function issueBranch(number: number) {
  if (!Number.isSafeInteger(number) || number < 1) throw Error('Issue 编号无效。')
  return 'codex/issue-' + number
}
export type IssueProject = { root: string; key: string; number: number; base: string }

export type PullPreview = Omit<ProjectDiff, 'tree'> & { release: ReleaseReview }
export type ProjectDiff = {
  tree: string
  digest: string
  files: string[]
  diff: string
  branch: string
  base: string
}

export const approvalSchema = z.strictObject({ level: z.enum(releaseLevels), acknowledged: z.boolean() })
export type ReleaseApproval = z.infer<typeof approvalSchema>
export type PullIntent = Proposal & {
  release?: ReleaseApproval
  sha: string
  digest: string
  next?: { sha: string; digest: string; title: string; release?: ReleaseApproval }
}
export type PullInfo = {
  release?: ReleaseSetting
  releaseError?: string
  number: number
  sha: string
  state: 'open' | 'draft' | 'closed' | 'merged'
}
export function checkPullText(value: Proposal) {
  const { title, body } = proposalSchema.parse(value)
  const combined = title + '\n' + body
  publicText(combined)
  if (/<!--\s*tandem-release\b/i.test(combined)) throw Error('发布标记由工作台生成，请删除手写标记后再提交。')
  if (
    /\b(?:close[sd]?|fix(?:e[ds])?|resolve[ds]?)\s*:?\s*(?:[\w.-]+\/[\w.-]+)?(?:#|https?:\/\/)\S+/i.test(
      combined,
    )
  )
    throw Error('工作台会自动关联本 Issue，请删除额外的关闭指令。')
  return { title, body }
}

const id = z.uuid()
const botId = z.string().trim().min(1).max(160)
const number = z.number().int().positive().safe()
const viewerId = number
export const issueCommand = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('view') }),
  z.strictObject({ op: z.literal('sync') }),
  z.strictObject({ op: z.literal('begin'), botId }),
  z.strictObject({ op: z.literal('discard'), id }),
  z.strictObject({ op: z.literal('say'), id, text: z.string().trim().min(1).max(24000) }),
  z.strictObject({ op: z.literal('propose'), id }),
  z.strictObject({ op: z.literal('save'), id, proposal: proposalSchema }),
  z.strictObject({ op: z.literal('publish'), id, proposal: proposalSchema, viewerId }),
  z.strictObject({ op: z.literal('allowRetry'), id }),
  z.strictObject({ op: z.literal('claim'), number, botId, viewerId }),
  z.strictObject({ op: z.literal('stop'), key: z.union([id, z.string().regex(/^[1-9]\d{0,15}$/)]) }),
  z.strictObject({ op: z.literal('preview'), number }),
  z.strictObject({
    op: z.literal('submit'),
    release: approvalSchema,
    number,
    viewerId,
    proposal: proposalSchema,
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({ op: z.literal('retryPull'), number, viewerId }),
  z.strictObject({
    op: z.literal('update'),
    release: approvalSchema,
    number,
    viewerId,
    title: proposalSchema.shape.title,
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({ op: z.literal('open'), target: z.enum(['issue', 'pull']), number }),
  z.strictObject({ op: z.literal('site'), target: z.enum(['repo', 'cli']) }),
])
export type IssueAction = z.infer<typeof issueCommand>
