import { useState } from 'react'
import { ArrowRight, Plus, Trash2, GitFork, AlertTriangle } from 'lucide-react'
import type { Ticket } from '../shared/types'
import { problemWithChoice, problemWithRoles } from '../shared/execution'
import { BindingFields } from './Agents'
import { node, output, specItems, linkedSpec } from '../shared/workflow'
import {
  parsePlan,
  validatePlan,
  waves,
  stepCount,
  validateCoverage,
  collisions,
  development,
  proposal,
  taskIssue,
  pipeline,
} from '../shared/tickets'
import { RolePicker } from './RolePicker'
import { useStudio, Modal, Button, Select, IconButton, cn } from './ui'

const blank = (id: string): Ticket => ({
  id,
  title: '',
  brief: '',
  criteria: [],
  after: [],
  strategy: 'delivery',
})
function initial(raw: string, fallback: Ticket[], legacy: boolean) {
  if (raw) {
    try {
      // Only the operator selects which provider receives project context.
      return {
        list: legacy
          ? parsePlan(raw).map((t): Ticket => ({
              ...t,
              bot: undefined,
              sandbox: undefined,
              sourceId: undefined,
              profileId: undefined,
              agent: undefined,
              model: undefined,
            }))
          : proposal(raw),
        note: '',
      }
    } catch (e) {
      return { list: [blank('T1')], note: (e as Error).message }
    }
  }
  return {
    list: fallback.length
      ? fallback.map((t): Ticket => ({ ...t, strategy: t.strategy ?? 'implementation' }))
      : [blank('T1')],
    note: '',
  }
}
export function Plan() {
  const { flow: w, act, confirm, open, advance, toast, exec, settings } = useStudio()
  const existing =
    !!w.tickets.length && node(w, 'plan').revisions.at(-1)?.by === 'human' && !node(w, 'plan').stale
  const [source] = useState(() => {
    const anchor = node(w, 'plan')
    return initial(existing ? '' : output(anchor), anchor.stale ? [] : w.tickets, w.demo)
  })
  const [list, set] = useState(source.list)
  const [roles, setRoles] = useState(node(w, 'plan').roles ?? {})
  const [trace, requireTrace] = useState(!!w.requireToolTrace)
  const [limit, setLimit] = useState(w.reworkLimit ?? 0)
  const [isolate, isolation] = useState(!!w.isolated)
  const spec = linkedSpec(w, node(w, 'plan'))
  const required = specItems(spec)
  const used = new Set(list.flatMap(t => t.covers ?? []))
  const isolated = isolate && list.some(development)
  const [id, select] = useState(list[0].id)
  const [busy, setBusy] = useState(false)
  const current = list.find(t => t.id === id)!
  const update = (changes: Partial<Ticket>) => set(list.map(t => (t.id === id ? { ...t, ...changes } : t)))
  const close = () => open(null)
  function add() {
    let k = list.length + 1
    while (list.some(t => t.id.toLowerCase() === 't' + k)) k++
    const newId = 'T' + k
    set([...list, blank(newId)])
    select(newId)
  }
  function remove() {
    const kept = list
      .filter(t => t !== current)
      .map(t => ({ ...t, after: t.after.filter(dep => dep !== id) }))
    set(kept)
    select(kept[0].id)
  }
  const normalized = list.map(t => ({
    ...t,
    files: t.files?.map(f => f.trim()).filter(Boolean),
    criteria: t.criteria.map(c => c.trim()).filter(Boolean),
  }))
  let issue = ''
  let layers: Ticket[][] = []
  const overlaps = collisions(list)
  const count = stepCount(list, isolated)
  const activeRoles = new Set(list.flatMap(t => pipeline(t, isolated)))
  const scopeIssue = w.demo || existing ? '' : taskIssue(normalized)
  try {
    validatePlan(normalized)
    layers = waves(normalized)
    validateCoverage(normalized, required.length)
    issue = scopeIssue || problemWithRoles(settings, roles, activeRoles) || ''
    if (!issue)
      for (const t of normalized) {
        const why = problemWithChoice(settings, t)
        if (why) {
          issue = t.id + ' · ' + why
          break
        }
      }
  } catch (e) {
    issue = (e as Error).message
  }
  async function submit() {
    if (issue || busy) return
    if (
      w.tickets.length &&
      !(await confirm({
        title: '重新生成开发节点？',
        body: '之前的开发记录将保留，原有代码不变。请重新检查连接到开发节点的自定义依赖。',
        ok: '重新生成',
      }))
    )
      return
    setBusy(true)
    try {
      const next = await act({
        type: 'plan',
        tickets: normalized,
        isolated,
        roles,
        requireToolTrace: trace,
        reworkLimit: isolated ? limit : 0,
      })
      close()
      advance(next, 'plan')
      toast('已生成 ' + list.length + ' 项任务。' + (isolated ? '各实施任务将使用独立副本。' : ''))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title="开始实施 · 确认任务图"
      icon={GitFork}
      size="large plan-editor"
      sub={
        (spec ? '依据 Spec v' + spec.revisions.length + ' · ' : '') +
        '按可交付的功能横向拆分，每张卡负责一项结果。在同一次执行中完成实现与测试。'
      }
      onClose={close}
      footer={
        <>
          {issue ? (
            <span className="row grow warn-text">
              <AlertTriangle size={14} />
              {issue}
            </span>
          ) : (
            <span className="grow hint">
              {list.length} 项任务 · {count > list.length && count + ' 个内部步骤 · '}{' '}
              {normalized.reduce((sum, t) => sum + t.criteria.length, 0)} 项验收条件
            </span>
          )}
          <Button onClick={close}>取消</Button>
          <Button className="primary" disabled={!!issue || busy} onClick={submit}>
            确认并生成节点
            <ArrowRight size={15} />
          </Button>
        </>
      }
    >
      <div className="split">
        <aside className="choice-list">
          <h4>
            依赖预览<small>同层无先后</small>
          </h4>
          {layers.length ? (
            <div className="task-layers">
              {layers.map((layer, i) => (
                <div key={i}>
                  <small>{i + 1}</small>
                  <div>
                    {layer.map(t => (
                      <button
                        key={t.id}
                        title={t.title + ' · 前置 ' + (t.after.join('、') || '无')}
                        onClick={() => select(t.id)}
                        className={cn('batch-chip', t.id === id && 'on')}
                      >
                        {t.id}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="hint">补全任务后显示依赖。</p>
          )}
          <p className="hint layer-note">只连真实依赖。写入同一工程时仍会排队。</p>
          <h4>
            任务清单 <small>{list.length} / 32</small>
          </h4>
          {list.map(t => (
            <button key={t.id} className={cn('choice', t.id === id && 'picked')} onClick={() => select(t.id)}>
              <b>{t.id}</b>
              <span className="grow ellipsis">{t.title || '未命名任务'}</span>
            </button>
          ))}
          <Button className="small fill" onClick={add} disabled={list.length >= 32}>
            <Plus size={14} />
            新增任务
          </Button>
          {list.some(development) && (
            <div className="plan-isolation">
              <label className="check-item">
                <input
                  type="checkbox"
                  aria-label="隔离并行实施"
                  checked={isolate}
                  onChange={e => isolation(e.target.checked)}
                />
                隔离并行实施
              </label>
              <p className="hint">
                {isolated
                  ? '每项使用独立 Git 副本，自动加上独立审查和人工合入，均在任务内处理。'
                  : '同一目录的写入串行，独立只读任务可并行。'}
              </p>
              {isolated && (
                <label className="review-policy">
                  审查要求修改时
                  <Select
                    aria-label="自动返修"
                    value={limit}
                    onChange={e => setLimit(Number(e.target.value))}
                  >
                    <option value={0}>暂停，由我决定</option>
                    <option value={1}>每项自动返修 1 次</option>
                    <option value={2}>每项最多返修 2 次</option>
                  </Select>
                  {limit > 0 && (
                    <p className="hint">
                      运行流程时将意见发给实现节点，修改后重新审查。每轮最多增加两次 Agent 调用，遇阻转人工。
                    </p>
                  )}
                </label>
              )}
            </div>
          )}
          {!w.demo && (
            <div className="plan-isolation">
              <label className="check-item">
                <input
                  type="checkbox"
                  aria-label="要求工具结果"
                  checked={trace}
                  onChange={e => requireTrace(e.target.checked)}
                />
                要求工具结果
              </label>
              <p className="hint">
                {trace
                  ? '若执行器未返回工具结果，任务检查和下游验证将暂停。仍需核实结果内容。'
                  : '默认按 Agent 提交的结论与说明判断。'}
              </p>
            </div>
          )}
          {required.length > 0 && (
            <div className="coverage">
              <span>Spec 条款覆盖</span>
              <b>
                {required.filter((_, i) => used.has(i + 1)).length}/{required.length}
              </b>
            </div>
          )}
        </aside>
        <div className="choice-detail form" key={current.id}>
          {source.note && <div className="warning-block">{source.note}</div>}
          {(!!scopeIssue || !!source.note) && !existing && !w.demo && (
            <div className="warning-block">
              {scopeIssue}
              <Button
                className="small soft"
                disabled={busy}
                onClick={async () => {
                  if (
                    !(await confirm({
                      title: '让规划 Bot 重新拆分？',
                      body: '会发起新的规划请求。当前编辑内容不会保存，已有产出会保留。',
                      ok: '重新拆分',
                    }))
                  )
                    return
                  setBusy(true)
                  try {
                    if (
                      await exec(
                        'plan',
                        '请把调研、测试和复核放回对应功能的实施要求，按实际可交付的功能重新横向拆分。只返回 strategy 为 delivery 的完整计划。',
                      )
                    )
                      close()
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                按交付结果重新拆分
              </Button>
            </div>
          )}
          <div className="row">
            <b className="grow">{current.id} · 任务详情</b>
            <IconButton title="移除任务" disabled={list.length === 1} onClick={remove}>
              <Trash2 size={15} />
            </IconButton>
          </div>
          {isolated && (
            <div className="warning-block">
              {w.demo
                ? '演练将模拟独立副本与人工合入。'
                : '需 Git 仓库根目录。执行时复制已跟踪及未忽略的新文件，不含被忽略的依赖。副本保存在本机，审查后手动合入。'}
            </div>
          )}
          {!!overlaps.length && (
            <div className="warning-block">
              并行任务可能改动同一文件，建议调整依赖。{overlaps.slice(0, 3).join('、')}
            </div>
          )}
          <label>
            任务标题
            <input
              maxLength={90}
              value={current.title}
              placeholder="描述可交付的行为"
              onChange={e => update({ title: e.target.value })}
            />
          </label>
          <div className="field-grid">
            <label>
              执行方式
              <Select
                aria-label="任务类型"
                value={current.strategy || 'delivery'}
                onChange={e => update({ strategy: e.target.value as Ticket['strategy'] })}
              >
                <option value="delivery">
                  {isolated ? '实施与自测 · 隔离审查后合入' : '实施与自测 · 一次执行'}
                </option>
                <option value="reviewed">实施与自测 + 独立 CR</option>
                <option value="implementation">分步执行 · 测试、实施、审查</option>
                {current.strategy === 'research' && <option value="research">已有调研 · 只读</option>}
                {current.strategy === 'validation' && <option value="validation">已有验证 · 只读</option>}
              </Select>
            </label>
            <label>
              预计改动文件
              <input
                maxLength={3000}
                placeholder="用逗号分隔，可选"
                value={current.files?.join(',') || ''}
                onChange={e => update({ files: e.target.value.split(/[,，]/) })}
              />
            </label>
          </div>
          <label>
            范围与说明
            <textarea
              rows={3}
              maxLength={6400}
              value={current.brief}
              onChange={e => update({ brief: e.target.value })}
              placeholder="任务包含哪些改动，哪些行为应保持不变？"
            />
          </label>
          <label>
            验收条件 <small>每行一条</small>
            <textarea
              rows={3}
              value={current.criteria.join('\n')}
              onChange={e => update({ criteria: e.target.value.split('\n') })}
              placeholder="给定某个前提，当…时，应当…"
            />
          </label>
          {list.length > 1 && (
            <div className="field">
              <b>前置任务</b>
              <div className="check-list">
                {list
                  .filter(t => t !== current)
                  .map(t => (
                    <label className="check-item" key={t.id}>
                      <input
                        type="checkbox"
                        checked={current.after.includes(t.id)}
                        onChange={e =>
                          update({
                            after: e.target.checked
                              ? [...current.after, t.id]
                              : current.after.filter(k => k !== t.id),
                          })
                        }
                      />
                      <span>
                        {t.id} · {t.title || '未命名任务'}
                      </span>
                    </label>
                  ))}
              </div>
            </div>
          )}
          {required.length > 0 && (
            <div className="field">
              <b>关联 Spec 验收条件</b>
              <div className="check-list">
                {required.map((text, i) => (
                  <label className="check-item" key={i}>
                    <input
                      type="checkbox"
                      checked={current.covers?.includes(i + 1) ?? false}
                      onChange={e =>
                        update({
                          covers: e.target.checked
                            ? [...(current.covers ?? []), i + 1]
                            : current.covers?.filter(n => n !== i + 1),
                        })
                      }
                    />
                    <span>
                      #{i + 1}　{text}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}
          <BindingFields
            key={current.id}
            value={current}
            update={b =>
              update({
                agent: b.agent,
                model: b.model,
                bot: b.bot,
                sandbox: b.sandbox,
                sourceId: b.sourceId,
                profileId: b.profileId,
              })
            }
            compact
            emptyBot="按节点职责自动分配"
            modelLabel="任务模型 ID"
          />
          <p className="hint">这里指定当前任务的 Bot。下面的批量分工对所有任务生效，并优先于单项设置。</p>
          <RolePicker value={roles} update={setRoles} allowed={activeRoles} />
          <p className="hint">
            {w.demo
              ? '本地演练会使用固定结果，不会写入项目。'
              : '确认后还可以逐节点切换执行器和模型。只读任务按依赖关系并行，写入任务按隔离设置执行。'}
          </p>
        </div>
      </div>
    </Modal>
  )
}
