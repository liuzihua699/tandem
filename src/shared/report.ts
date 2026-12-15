import type { Workflow, Step, RunInfo } from './types.ts'
import { releaseChecks, waitingLabel, pendingReason } from './resolution.ts'
import { names } from './types.ts'
import {
  checklist,
  latest,
  needsVerdict,
  ownsRun,
  specItems,
  stagesOf,
  linkedSpec,
  documentNodes,
} from './workflow.ts'
import { visibleSteps } from './task-graph.ts'
import { strategyName, waves } from './tickets.ts'

/** Use the actual run for this instance. A replacement task can reuse the same short id. */
export function evidenceIndex(w: Workflow, runs: RunInfo[]) {
  const consultations = new Set((w.exchanges || []).filter(q => !q.revision).map(q => q.id))
  const index = new Map<string, RunInfo>()
  const nodes = new Map(w.steps.map(n => [n.id, n]))
  for (const r of runs) {
    const n = nodes.get(r.node)
    if (n && !index.has(n.id) && !consultations.has(r.id) && ownsRun(n, r)) index.set(n.id, r)
  }
  return (s: Step) => index.get(s.id)
}
export function observed(r?: RunInfo) {
  if (!r) return '尚无运行记录'
  if (r.agent === 'demo') return '本地演练'
  if (r.status === 'running') return '正在收集'
  const data = r.evidence
  if (!data) return '查看历史动向'
  const values = [
    data.results ? data.results + ' 条工具结果' : '',
    data.changes ? data.changes + ' 个文件变更' : '',
  ].filter(Boolean)
  return values.join(' · ') || '未记录工具结果或变更'
}
export function activePlan(w: Workflow) {
  const plan = w.steps.find(n => n.kind === 'plan')
  return plan && plan.status === 'done' && w.tickets.length ? plan : undefined
}
export function assignedTo(w: Workflow, spec?: Step) {
  const plan = activePlan(w)
  return spec && plan && linkedSpec(w, plan) === spec ? w.tickets : []
}
const date = (v: number) => new Date(v).toLocaleString('zh-CN', { hour12: false })
const labels = {
  idle: '待执行',
  waiting: '待确认',
  running: '运行中',
  error: '执行失败',
  cancelled: '已中断',
  done: '已完成',
}
function status(s: Step) {
  if (s.status === 'waiting' && needsVerdict(s)) return waitingLabel(s)
  if (s.status === 'idle' && s.stale) return '需重跑'
  return labels[s.status]
}
function table(head: string[], rows: string[][]) {
  const line = (row: string[]) =>
    '| ' + row.map(x => x.replaceAll('|', '\\|').replace(/\s+/g, ' ').trim()).join(' | ') + ' |'
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n')
}
// Compact delivery documents contain public-facing conclusions, never process commands or prompts.
export function report(w: Workflow, runs: RunInfo[]) {
  const sections: string[] = []
  const stages = stagesOf(w)
  const spec = w.steps.find(n => n.kind === 'spec')
  const signed = spec && !spec.stale && !!w.signed && w.signed === latest(spec)?.id
  const accept = w.steps.find(n => n.kind === 'accept')
  const checks = checklist(w)
  const plan = activePlan(w)
  const assigned = assignedTo(w, spec)
  const current = evidenceIndex(w, runs)
  const covered = specItems(spec)
  const rows = visibleSteps(w)
  const done = rows.filter(n => n.status === 'done').length
  const summary = [
    w.origin || '四步开发法',
    date(w.updated),
    done + '/' + rows.length + ' 个节点完成',
    spec && latest(spec)
      ? 'Spec v' + spec.revisions.length + (signed ? ' 已签署' : spec.stale ? ' 已失效' : ' 未签署')
      : '',
    accept ? (accept.status === 'done' ? '已签收' : '待验收') : '未设置验收节点',
  ]
    .filter(Boolean)
    .join(' · ')
  sections.push('## 交付总览', summary)
  if (w.demo) sections.push('> 这是本地演练记录。未调用真实模型、修改工程或执行项目测试。')
  if (w.tickets.length && !plan) sections.push('> 任务计划待重新确认。旧任务的运行结果仅供追溯。')
  sections.push(
    table(
      ['阶段', '完成节点', '阶段资料', '有效产物'],
      stages.map((name, i) => {
        const group = rows.filter(s => s.phase === i)
        return [
          name,
          group.filter(s => s.status === 'done').length + ' / ' + group.length,
          String(w.materials.filter(m => m.phase === i).length),
          String(w.steps.filter(n => n.phase === i && !n.stale && latest(n)).length),
        ]
      }),
    ),
  )
  const docs = documentNodes(w)
  if (spec && docs.length)
    sections.push(
      '## 需求文档版本',
      table(
        ['文档', '版本', '状态'],
        [spec, ...docs].map(n => {
          const version = latest(n)
          const locked =
            signed && !n.stale && version && (n === spec || w.signedDocuments?.[n.id] === version.id)
          return [
            n.document?.name || '主 Spec',
            version ? 'v' + n.revisions.length : '—',
            locked ? '已签署' : status(n),
          ]
        }),
      ),
    )
  if (covered.length) {
    sections.push(
      '## Spec 条款追踪',
      table(
        ['编号', '验收条件', '关联任务', '人工验收'],
        covered.map((text, i) => [
          '#' + (i + 1),
          text,
          assigned
            .filter(t => t.covers?.includes(i + 1))
            .map(t => t.id)
            .join('、') || '未关联',
          !checks.some(c => c.key === 'spec-' + i)
            ? '未接入'
            : w.checks.includes('spec-' + i)
              ? '已勾选'
              : '待验证',
        ]),
      ),
    )
  }
  if (plan) {
    sections.push(
      '## 任务依赖',
      [
        w.isolated ? '隔离并行实施' : '共享工程',
        w.requireToolTrace ? '要求工具结果' : '要求结论与说明',
        w.reworkLimit ? '每项最多自动返修 ' + w.reworkLimit + ' 次' : '未开启自动返修',
      ].join(' · '),
    )
    const layers = waves(w.tickets)
    sections.push(
      table(
        ['层级', '任务', '执行方式', '前置任务', '完成节点'],
        layers.flatMap((group, i) =>
          group.map(t => {
            const group = w.steps.filter(s => s.ticket === t.id)
            return [
              String(i + 1),
              t.id + ' · ' + t.title,
              strategyName(
                !t.strategy && group.some(s => s.kind === 'test') ? { ...t, strategy: 'implementation' } : t,
              ),
              t.after.join('、') || '无',
              group.filter(s => s.status === 'done').length + ' / ' + group.length,
            ]
          }),
        ),
      ),
    )
  }
  const gates = w.steps.filter(n => needsVerdict(n) || n.merge)
  if (gates.length) {
    sections.push('## 验证与合入证据', '请核对具体结果。工具记录的条数不代表测试通过。')
    sections.push(
      table(
        ['节点', '当前状态', '实际执行者', '最近记录', '运行编号'],
        gates.map(n => {
          const r = current(n)
          const detail =
            n.proofIssue ||
            (n.merge
              ? n.status === 'done'
                ? w.demo
                  ? '已模拟合入'
                  : '已人工核对'
                : '待合入'
              : observed(r))
          return [
            (n.ticket ? n.ticket + ' · ' : '') + n.title,
            status(n),
            n.merge ? '本人' : r ? names[r.agent] + (r.model ? ' / ' + r.model : '') : '—',
            detail,
            r ? r.id : '—',
          ]
        }),
      ),
    )
  }
  const issues = w.steps.flatMap(s => {
    const reason = pendingReason(s)
    return reason ? [[s.title, waitingLabel(s), reason.summary, reason.impact, reason.next]] : []
  })
  if (issues.length) sections.push('## 尚未解决', table(['节点', '状态', '问题', '影响', '建议'], issues))
  const preflight = releaseChecks(w)
  if (preflight.length)
    sections.push(
      '## 上线前核验',
      '本地验收和目标环境核验分开记录。未核验的事项不代表已经通过。',
      table(
        ['节点', '核验事项', '核验记录'],
        preflight.map(c => [
          c.step.title,
          c.text,
          c.verified ? date(c.verified.at) + ' · ' + c.verified.note : '待核验',
        ]),
      ),
    )
  if (checks.length)
    sections.push(
      '## 人工验收清单',
      checks
        .map(c => '- [' + (w.checks.includes(c.key) ? 'x' : ' ') + '] ' + c.group + ' · ' + c.text)
        .join('\n'),
    )
  if (w.sent?.length || w.materials.some(m => m.from)) {
    const incoming = w.materials.flatMap(m =>
      m.from
        ? [
            [
              date(m.from.at),
              m.from.flowName + ' / ' + m.from.stage,
              m.from.title + ' v' + m.from.version,
              w.name + ' / ' + (m.phase === undefined ? '全流程' : stages[m.phase]),
            ],
          ]
        : [],
    )
    const outgoing = (w.sent || [])
      .filter(m => m.target !== w.id)
      .map(m => [
        date(m.at),
        w.name + ' / ' + m.stage,
        m.title + ' v' + m.version,
        m.targetName + ' / ' + m.targetStage,
      ])
    if (incoming.length || outgoing.length)
      sections.push('## 阶段交付记录', table(['时间', '来自', '产物', '交给'], [...incoming, ...outgoing]))
  }
  if (w.exchanges?.length)
    sections.push(
      '## 协作记录',
      table(
        ['时间', '类型', '发起节点', '接收节点', '处理结果'],
        w.exchanges.map(q => [
          date(q.at),
          q.revision ? '审查退回' : '协作咨询',
          q.fromTitle,
          q.toTitle,
          q.revision
            ? '已交给实现节点'
            : q.status === 'success'
              ? '已回复'
              : q.status === 'running'
                ? '等待中'
                : '未完成',
        ]),
      ),
    )
  return sections
}
