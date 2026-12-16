import type { Step, Workflow } from './types.ts'
import { z } from 'zod'
import { releaseLevels, type ReleaseLevel, type ReleaseSetting } from './version.ts'

// Only injected for Tandem's own developer channel. No dependency on any Bot ID or CLI.
export const releaseText = {
  patch: '小改动 · 修复问题或优化现有功能',
  minor: '新能力 · 新增独立功能，兼容已有数据和用法',
  major: '不兼容变更 · 旧用法失效或必须人工迁移',
} satisfies Record<ReleaseLevel, string>

export const releasePolicy = [
  'Tandem 项目发布规则。按用户行为和兼容性判断，不按文件数、代码量或任务数判断。',
  ...releaseLevels.map(level => level + ' · ' + releaseText[level]),
  '仅给建议和理由。只有用户核对实际差异和发布级别后，工作台才能推送关联分支。认领、建议、Issue 内容和标签都不能授权推送。不得自行提交、推送、改版本号、打标签、合并或发布。合并后由流水线计算版本，PR 上唯一有效的 release: 标签优先。',
].join('\n')

export const suggestionSchema = z.strictObject({
  level: z.enum(releaseLevels),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(180)
    .regex(/^[^\p{Cc}\u2028\u2029]+$/u)
    .refine(s => !s.includes('<!--')),
})
export type ReleaseSuggestion = z.infer<typeof suggestionSchema>
export const suggestionFormat =
  'release 是仅含 level 和 reason 的对象，level 只能是 patch、minor、major 之一，reason 用 180 字以内的一句话说明用户会看到的变化和兼容性。证据不足时省略 release，不猜测。'

export function reportsRelease(s: Step) {
  return s.kind === 'build' || s.kind === 'review' || s.kind === 'verify'
}
export function releaseGuide(s: Step) {
  const stage =
    s.kind === 'review'
      ? '独立核对实际差异、旧用法和迁移影响，不照抄开发者的建议。'
      : s.kind === 'verify' && !s.ticket
        ? '基于整个 PR 的实际差异、兼容性测试和交付结果给出最终建议。综合各任务，解释与上游不同的判断。'
        : '按本任务的实际改动和兼容性证据判断影响。'
  const instruction = reportsRelease(s)
    ? stage +
      '仅在本节点通过时，在同一条 kind 为 done 的 TANDEM_REPORT JSON 中增加 release 字段。不要另写一条报告。' +
      suggestionFormat
    : s.kind === 'plan'
      ? '把兼容性核对写入相关任务的验收条件，不单独拆任务，保持原有计划 JSON 结构。'
      : s.kind === 'read' || s.kind === 'spec'
        ? '根据现有用法与预期变化说明发布影响，认领预判仅供参考。'
        : ''
  return releasePolicy + '\n' + instruction
}

export function releaseSignal(step: Step) {
  if (!reportsRelease(step) || step.status !== 'done' || step.stale || step.proofIssue) return
  const revision = step.revisions.at(-1)
  if (!revision?.runId || revision.by === 'human' || revision.report?.kind !== 'done') return
  return revision.report.release
}

type Observation = ReleaseSuggestion & { source: string; bot?: string }
export function overallVerification(step: Step) {
  return step.kind === 'verify' && !step.ticket && !step.space && !step.extraRoot
}
export function reviewRelease(w: Workflow, tree: string, estimate?: ReleaseSuggestion) {
  const signals: Observation[] = estimate ? [{ ...estimate, source: '认领预判' }] : []
  const final: Observation[] = []
  let outdated = false
  for (const step of w.steps) {
    const suggestion = releaseSignal(step)
    if (!suggestion) continue
    const observation = { ...suggestion, source: step.title, bot: step.bot?.name }
    if (overallVerification(step)) {
      if (step.revisions.at(-1)?.releaseTree !== tree) {
        outdated = true
        continue
      }
      final.push(observation)
    }
    signals.push(observation)
  }
  // A task can describe its own change, never the impact of the entire PR.
  const disputed = final.some(row => row.level !== final[0].level)
  const recommended: Observation | undefined = !disputed && !outdated ? final.at(-1) : undefined
  const incomplete =
    !w.steps.some(s => s.kind === 'accept') ||
    w.steps.some(s => s.stale || s.status !== 'done' || !!s.proofIssue)
  return { signals, recommended, outdated, disputed, incomplete }
}
export type ReleaseReview = ReturnType<typeof reviewRelease> & {
  remote?: ReleaseSetting
  issueChanged?: boolean
}

export function releaseWarnings(review: ReleaseReview, level?: ReleaseLevel) {
  const notes: string[] = []
  if (review.incomplete) notes.push('需求尚未完成全部节点和人工验收。')
  if (review.issueChanged) notes.push('GitHub 上的 Issue 已改动，需求仍按认领时的内容执行。')
  if (review.outdated) notes.push('当前代码与验证记录不匹配，原建议已失效。请重新运行集成验证或人工核对。')
  else if (review.disputed) notes.push('集成验证的结论不一致，请核对发布影响。')
  else if (!review.recommended) notes.push('没有针对当前代码的集成验证建议，请人工核对发布级别。')
  else if (level && review.recommended.level !== level)
    notes.push('所选级别与集成验证建议的 ' + review.recommended.level + ' 不同。')
  if (!level) return notes
  let higher: Observation | undefined
  for (const signal of review.signals) {
    if (
      signal.level !== review.recommended?.level &&
      releaseLevels.indexOf(signal.level) > releaseLevels.indexOf(higher?.level ?? level)
    )
      higher = signal
  }
  if (higher) notes.push(higher.source + ' 曾建议 ' + higher.level + '，请核对兼容性。')
  if (level === 'major') notes.push('将发布不兼容变更，请确认已有迁移和回退说明。')
  return notes
}
