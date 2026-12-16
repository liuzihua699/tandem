import { z } from 'zod'
import { suggestionSchema } from './issue-release.ts'
import type { Step, Workflow, Revision } from './types.ts'

const line = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .regex(/^[^\p{Cc}\u2028\u2029]+$/u)
const reportSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('done'),
    release: suggestionSchema.optional(),
    checks: z.array(line(300)).max(12).optional(),
  }),
  z.strictObject({
    kind: z.enum(['technical', 'business', 'permission', 'environment', 'upstream']),
    summary: line(120),
    impact: line(200),
    next: line(240),
    source: line(100).optional(),
  }),
])

export type Resolution = z.infer<typeof reportSchema>
export const isExecution = (s: Step) => ['build', 'test', 'verify', 'review'].includes(s.kind)
export const verdict = (text: string) => text.trim().match(/\[TANDEM:(PASS|CHANGES|BLOCKED)\]\s*$/)?.[1]
export const displayText = (text: string) => text.replace(/\s*\[TANDEM:(PASS|CHANGES|BLOCKED)\]\s*$/, '')

// Only the final answer can supply metadata. Never infer a pass, new tool grant or
// retry from natural language, intermediate output, or a historical conversation.
export function readResolution(
  text: string,
  allowRelease = false,
): { content: string; report?: Resolution; error?: string } {
  const decision = verdict(text)
  const body = displayText(text).trimEnd()
  const rows = body.split(/\r?\n/)
  const markers = rows.filter(row => /^\s*TANDEM_REPORT\b/.test(row))
  const duplicate = rows.some(row => /^\s*\[TANDEM:(PASS|CHANGES|BLOCKED)\]\s*$/.test(row))
  if (!markers.length && !duplicate) return { content: text }
  const plain = rows
    .filter(row => !/^\s*TANDEM_REPORT\b/.test(row))
    .join('\n')
    .trimEnd()
  const content = decision ? plain + '\n[TANDEM:' + decision + ']' : plain
  const invalid = { content, error: '结论与处理说明不一致或格式不完整，请让 Bot 重新核对。' }
  if (duplicate || !decision || markers.length !== 1 || markers[0] !== rows.at(-1)) return invalid
  const json = markers[0].trim().replace(/^TANDEM_REPORT\s+/, '')
  if (json.length > 8192 || !json.startsWith('{')) return invalid
  try {
    const report = reportSchema.parse(JSON.parse(json))
    if (report.kind === 'done' && report.release && !allowRelease) return invalid
    if ((report.kind === 'done') !== (decision === 'PASS')) return invalid
    if (!plain.trim()) return { content, error: '只有结论，缺少实际依据。请让 Bot 补充检查结果。' }
    return { content, report }
  } catch {
    return invalid
  }
}

export function pendingReason(s: Step) {
  if (!isExecution(s) || s.status !== 'waiting' || s.stale || s.proofIssue) return
  const report = s.revisions.at(-1)?.report
  return report?.kind === 'done' ? undefined : report
}

export function needsChoice(s: Step) {
  const kind = pendingReason(s)?.kind
  return kind === 'business' || kind === 'permission'
}

export const reasonLabels = {
  technical: '待排查',
  business: '需要你决定',
  permission: '待授权',
  environment: '等待环境',
  upstream: '待上游补充',
}
export function waitingLabel(s: Step) {
  if (s.proofIssue) return '证据不足'
  const reason = pendingReason(s)
  return reason ? reasonLabels[reason.kind] : '待排查'
}

export function releaseChecks(w: Workflow, visible = w.steps) {
  return visible.flatMap(step => {
    if (step.stale || step.status !== 'done' || step.proofIssue) return []
    const revision = step.revisions.at(-1)
    if (revision?.report?.kind !== 'done') return []
    return (revision.report.checks ?? []).map((text, index) => ({
      key: revision.id + '_' + index,
      index,
      step,
      text,
      revision,
      verified: revision.verified?.[index],
    }))
  })
}

export function revisionText(revision: Revision, scope: 'local' | 'handoff' = 'local') {
  const r = revision.report
  const body = displayText(revision.content)
  if (!r) return body
  if (r.kind !== 'done')
    return [reasonLabels[r.kind] + ' · ' + r.summary, '影响 · ' + r.impact, '建议 · ' + r.next, body].join(
      '\n\n',
    )
  const detail =
    scope === 'local' && r.release
      ? body + '\n\n发布建议 · ' + r.release.level + ' · ' + r.release.reason
      : body
  if (!r.checks?.length) return detail
  return [
    detail,
    '### 上线前核验',
    ...r.checks.map((text, i) => {
      // A recipient must verify their own target environment.
      const note = scope === 'local' ? revision.verified?.[i]?.note : undefined
      return '- [' + (note ? 'x' : ' ') + '] ' + text + (note ? ' · ' + note : '')
    }),
  ].join('\n')
}

export const executionRule = [
  '先完成能做的工作并给出真实证据。可复现的问题在本节点权限内自行定位、修复、复测。只读节点只查证，不越权改代码。不要用占位、空实现、默认关闭关键功能或跳过失败测试冒充完成。',
  '证据正文后另写一行 TANDEM_REPORT 和严格单行 JSON，最后一行只写状态标记。没有 Markdown 围栏，不得重复状态。正文写实际检查、结果、选择和局限。',
  '本节点验收项均有证据时写 TANDEM_REPORT {"kind":"done","checks":[]}，最后写 [TANDEM:PASS]。checks 只列上线前才可核验的事项，每项写明如何核验和失败时怎么办，最多 12 项、每项不超过 300 字。不要把环境核验写成提问，不要重复上游已有清单。',
  '未完成时写 TANDEM_REPORT {"kind":"technical","summary":"一句话说清卡在哪里","impact":"对使用者有什么影响","next":"推荐做法和下一步"}。字段各限 120、200、240 字。需修改写 [TANDEM:CHANGES]，缺少必要条件或未验证写 [TANDEM:BLOCKED]。未验证的本次验收项绝不能 PASS。',
  '按原因替换 kind。technical 为还能排查的代码或测试问题，upstream 为缺上游依据（可加 source 指定可只读询问的一个上游节点 id），environment 为本次验证确实缺运行环境。只有需要人做业务取舍才用 business，先用正文说明查过什么，为什么无法依据既有要求解决。在 summary 中只问一个业务问题，impact 用日常中文描述不同选择的实际差异，next 给出推荐方案。不要用文档序号、内部字段或数据库术语替代问题。授权、外部改动或不可逆操作用 permission。不得假设已获批准。',
].join('\n')
