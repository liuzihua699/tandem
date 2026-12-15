import { useState } from 'react'
import { ChevronRight, Cpu, Plus, Trash2, Link2, Settings2, Undo2 } from 'lucide-react'
import type { Step, Skill, Phase, Kind, Mode, Pass } from '../shared/types'
import { names, skills, kinds } from '../shared/types'
import { uniqueKinds } from '../shared/templates'
import { directions, matt } from '../shared/prompts'
import { branch, invalidated, isManual, isWrite, node, stagesOf } from '../shared/workflow'
import { useStudio, StateTag, Button, Select, Modal, IconButton, AgentIcon, cn, Glyph, STEP } from './ui'
import { RolePicker } from './RolePicker'
import { BindingFields } from './Agents'
import type { Binding } from './Agents'
import { execution, problemWithChoice, problemWithRoles } from '../shared/execution'
import { standardBot, botOf } from '../shared/bots'

import { workLabel as title, partTitle } from '../shared/task-graph'
export function Assign({ s }: { s: Step }) {
  const { flow: w, open, act, toast, settings } = useStudio()
  const [choice, setChoice] = useState<Binding>({
    agent: s.agent,
    model: s.model,
    bot: s.bot,
    sandbox: s.sandbox,
    sourceId: s.sourceId,
    profileId: s.profileId,
  })
  const { agent, model = '', bot } = choice
  const [batch, all] = useState(false)
  const peers = s.ticket
    ? w.steps.filter(n => n.kind === s.kind && n !== s && n.status !== 'done' && n.status !== 'running')
        .length
    : 0
  const close = () => open(null)
  const active = execution(settings, choice, standardBot(s)).agent
  async function save() {
    const problem = problemWithChoice(settings, choice)
    if (problem) return toast(problem, true)
    await act({
      type: 'assign',
      id: s.id,
      bot,
      agent,
      model: model.trim(),
      sandbox: choice.sandbox,
      sourceId: choice.sourceId,
      profileId: choice.profileId,
      sameKind: batch,
    })
    close()
    toast(
      w.demo
        ? '已保存执行配置，演练仍使用本地示例'
        : batch
          ? '已为 ' + (peers + 1) + ' 个节点指定 ' + names[active]
          : '下一次将使用 ' + names[active],
    )
  }
  return (
    <Modal
      title="分配 Bot"
      sub={
        w.demo
          ? s.ticket
            ? '演练不调用真实模型。要复用分工，请修改「开始实施」的动态任务分工。'
            : '演练不调用真实模型。选择将随模板保存，用于创建真实工作流。'
          : title(w, s) + ' · 仅影响下一次及后续运行'
      }
      size="small-dialog"
      icon={Cpu}
      onClose={close}
      footer={
        <>
          <Button className="subtle" onClick={() => open({ name: 'settings', tab: 'agents' })}>
            执行器设置
          </Button>
          <Button className="subtle" onClick={() => open({ name: 'settings', tab: 'sandboxes' })}>
            管理沙箱
          </Button>
          <span className="grow" />
          <Button onClick={close}>取消</Button>
          <Button className="primary" disabled={s.status === 'running'} onClick={save}>
            应用
          </Button>
        </>
      }
    >
      <div className="form">
        <BindingFields value={choice} update={setChoice} defaultBot={standardBot(s)} />
        {!w.demo && peers > 0 && (
          <label className="check-item">
            <input type="checkbox" checked={batch} onChange={e => all(e.target.checked)} />
            同时应用到另外 {peers} 个尚未完成且未运行中的「{partTitle(s)}」节点
          </label>
        )}
        {active === 'dsh' && !choice.sourceId && (
          <div className="warning-block">
            DSH 的模型可填「提供方/模型 ID」。仅填模型名时使用 deepseek-official，留空则继承默认值。需兼容
            headless 权限预设。
          </div>
        )}
        {!w.demo && (
          <p className="hint">切换时会携带本节点当前轮次的对话及上游依据。历史记录继续标注原执行器。</p>
        )}
      </div>
    </Modal>
  )
}

const kindNames: Record<Kind, string> = {
  custom: 'AI 任务',
  manual: '人工确认',
  read: '文档研读',
  repository: '代码仓库',
  document: '需求文档',
  meeting: '会议笔记',
  ask: 'AI 向我提问',
  challenge: '我反问 AI',
  spec: '编写 Spec',
  sign: '签署确认',
  plan: '开始实施 · 动态拆分',
  test: '编写失败测试',
  build: '实现与自测',
  review: '独立审查',
  verify: '集成验证',
  accept: '交付验收',
}
const defaults: Partial<Record<Kind, Skill>> = {
  read: 'domain-modeling',
  repository: 'codebase-design',
  ask: 'grill-with-docs',
  challenge: 'grilling',
  spec: 'to-spec',
  plan: 'to-tickets',
  test: 'tdd',
  build: 'implement',
  review: 'code-review',
  verify: 'tdd',
  accept: 'handoff',
}
export function Edit({ s, initial }: { s?: Step; initial?: number }) {
  const { flow: w, phase, selected, settings, act, open, confirm, toast, advance } = useStudio()
  const phases = stagesOf(w)
  const [p, setP] = useState<Phase>(s?.phase ?? initial ?? (phase === 'all' ? selected.phase : phase))
  const [name, label] = useState(s?.title || '')
  const [kind, choose] = useState<Kind>(s?.kind || 'custom')
  const [mode, setMode] = useState<Mode>(s?.mode ?? 'confirm')
  const [roles, setRoles] = useState(s?.roles ?? {})
  const [scope, setScope] = useState(s?.materials === undefined ? 'default' : s.materials ? 'all' : 'none')
  const [after, attach] = useState(
    !s &&
      !selected.extraRoot &&
      !selected.document &&
      selected.id &&
      (selected.phase === p || phase === 'all')
      ? selected.id
      : '',
  )
  const [prompt, type] = useState(s?.prompt || '')
  const [skill, use] = useState<Skill | undefined>(s?.skill)
  const [newChoice, changeChoice] = useState<Binding>({
    agent: s?.agent,
    model: s?.model,
    bot: s?.bot,
    sandbox: s?.sandbox,
    sourceId: s?.sourceId,
    profileId: s?.profileId,
  })
  const { agent, model = '', bot } = newChoice
  const [write, allow] = useState(!!s?.write)
  const [reuse, reconnect] = useState(true)
  const close = () => open(null)
  const writable = (kind === 'custom' && !s?.ticket) || kind === 'verify'
  const materialFlag = scope === 'default' ? undefined : scope === 'all'
  const selectedMode = kind === 'custom' ? (mode === 'confirm' && !s?.mode ? undefined : mode) : undefined
  const dirty =
    !!s &&
    (prompt !== s.prompt ||
      s.skill !== skill ||
      !!s.write !== (write && writable) ||
      s.kind !== kind ||
      s.mode !== selectedMode ||
      materialFlag !== s.materials ||
      (s.phase !== p && w.materials.some(m => m.phase === s.phase || m.phase === p)))
  const hasChild = !!s && w.steps.some(n => n.deps.includes(s.id))
  const special = !['manual', 'custom'].includes(kind)
  const active = execution(settings, newChoice, standardBot({ kind, skill })).agent
  const dependents = s ? invalidated(w, s.id) : []
  async function save() {
    const fields = {
      title: name,
      phase: p,
      skill,
      prompt,
      mode: selectedMode,
      write: writable && write,
      roles: kind === 'plan' ? roles : undefined,
    }
    if (kind === 'plan') {
      const roleError = problemWithRoles(settings, roles)
      if (roleError) return toast(roleError, true)
    }
    if (!s) {
      const issue = problemWithChoice(settings, newChoice)
      if (issue) return toast(issue, true)
    }
    if (s) {
      if (
        dirty &&
        dependents.length &&
        !(await confirm({
          title: '更新节点设置？',
          body: '本节点与相关下游需要重新执行。既有对话和产出会保留。',
          ok: '保存并重置',
        }))
      )
        return
      const updated = await act({
        type: 'configure',
        ...fields,
        id: s.id,
        kind: kind === 'custom' || kind === 'manual' ? kind : undefined,
        materials: materialFlag ?? null,
      })
      if (p !== s.phase || kind !== s.kind) advance(updated, '', s.id)
    } else {
      const updated = await act({
        type: 'add',
        ...fields,
        after: after || undefined,
        sandbox: newChoice.sandbox,
        sourceId: newChoice.sourceId,
        profileId: newChoice.profileId,
        kind,
        materials: materialFlag,
        bot,
        agent,
        model: model.trim(),
      })
      advance(updated, '', updated.steps.at(-1)!.id)
    }
    close()
    toast(s ? '节点已更新' : '已添加节点，从卡片底部拖线可连接下游')
  }
  async function remove() {
    if (
      !s ||
      !(await confirm({
        title: '移除「' + s.title + '」？',
        body:
          (s.kind === 'plan' && w.tickets.length ? '由它动态生成的任务节点也会移出画布。' : '') +
          (hasChild && s.deps.length && reuse ? '前后节点将自动接续。' : '关联的连线将断开。') +
          '受影响的下游需要重新执行，历史运行记录会保留。',
        ok: '移除',
        danger: true,
      }))
    )
      return
    const updated = await act({ type: 'remove', id: s.id, reconnect: reuse })
    close()
    advance(updated, '')
  }
  function chooseKind(next: Kind) {
    if (!name || name === kindNames[kind]) label(kindNames[next])
    choose(next)
    use(defaults[next])
    allow(false)
  }
  return (
    <Modal
      title={s ? '节点设置' : '添加节点'}
      size="edit-node"
      icon={s ? Settings2 : Plus}
      sub={s ? phases[s.phase] + ' · ' + kindNames[s.kind] : '决定谁来处理、接收哪些输入，以及何时交给下游。'}
      onClose={close}
      footer={
        <>
          {s && !s.ticket && !s.extraRoot && !s.document && (
            <Button className="subtle danger-link" disabled={s.status === 'running'} onClick={remove}>
              <Trash2 size={14} />
              移除节点
            </Button>
          )}
          <span className="grow" />
          <Button onClick={close}>取消</Button>
          <Button
            className="primary"
            disabled={!name.trim() || s?.status === 'running' || (!s && kind === 'custom' && !prompt.trim())}
            onClick={save}
          >
            {s ? '保存设置' : '添加节点'}
          </Button>
        </>
      }
    >
      <div className="form">
        <div className="field-grid">
          <label>
            节点名称
            <input
              autoFocus={!s}
              maxLength={90}
              disabled={!!s?.document}
              value={name}
              onChange={e => label(e.target.value)}
              placeholder="例如，复核接口兼容性"
            />
          </label>
          <label>
            节点类型
            <Select
              aria-label="节点类型"
              value={kind}
              disabled={!!s && (special || !!s.ticket)}
              onChange={e => chooseKind(e.target.value as Kind)}
            >
              {kinds
                .filter(k => k !== 'document' || s?.kind === 'document')
                .filter(k => !s || k === s.kind || ['custom', 'manual'].includes(k))
                .map(k => (
                  <option
                    value={k}
                    key={k}
                    disabled={uniqueKinds.includes(k) && w.steps.some(n => n.kind === k && n !== s)}
                  >
                    {kindNames[k]}
                  </option>
                ))}
            </Select>
          </label>
        </div>
        <div className="field-grid">
          <label>
            所属阶段
            <Select
              disabled={!!s?.document || !!s?.extraRoot}
              aria-label="所属阶段"
              value={p}
              onChange={e => setP(Number(e.target.value))}
            >
              {phases.map((v, i) => (
                <option key={i} value={i}>
                  {v}
                </option>
              ))}
            </Select>
          </label>
          {s ? (
            <div className="field">
              <label>上游</label>
              <Button className="fill" onClick={() => open({ name: 'depend', id: s.id })}>
                <Link2 size={14} />
                前置依赖 · {s.deps.length}
                <ChevronRight size={14} />
              </Button>
            </div>
          ) : (
            <label>
              前置节点
              <Select aria-label="前置节点" value={after} onChange={e => attach(e.target.value)}>
                <option value="">无前置 · 独立开始</option>
                {w.steps
                  .filter(n => !n.extraRoot && !n.document)
                  .map(n => (
                    <option key={n.id} value={n.id}>
                      {phases[n.phase]} / {title(w, n)}
                    </option>
                  ))}
              </Select>
            </label>
          )}
        </div>
        {s ? (
          <div className="row">
            <Button onClick={() => open({ name: 'assign', id: s.id })}>
              <AgentIcon agent={active} />
              {botOf(s).name} · {names[active]}
              {s.model ? ' · ' + s.model : ''}
              <ChevronRight size={14} />
            </Button>
            <small className="grow ellipsis">
              {isManual(s) ? '由本人确认，Agent 辅助' : isWrite(s) ? '执行前需要写入权限' : '只读执行'}
            </small>
          </div>
        ) : (
          <BindingFields
            value={newChoice}
            update={changeChoice}
            defaultBot={standardBot({ kind, skill })}
            compact
          />
        )}
        <div className="field-grid">
          <label>
            Matt 技能
            <Select
              aria-label="Matt 技能"
              value={skill || ''}
              onChange={e => use((e.target.value as Skill) || undefined)}
            >
              <option value="">不使用</option>
              {skills.map(k => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </Select>
          </label>
          {kind === 'custom' ? (
            <label>
              完成条件
              <Select
                aria-label="完成条件"
                disabled={!!s?.ticket}
                value={mode}
                onChange={e => setMode(e.target.value as Mode)}
              >
                <option value="confirm">AI 产出后由我确认</option>
                <option value="auto">成功返回后自动完成</option>
                <option value="check">仅明确报告通过时完成</option>
              </Select>
            </label>
          ) : (
            <div className="field">
              <label>节点职责</label>
              <p className="hint">{STEP[kind].role}</p>
            </div>
          )}
        </div>
        {skill && <p className="hint">{matt[skill]}</p>}
        {kind === 'plan' && <RolePicker value={roles} update={setRoles} />}
        {special && (
          <details className="input-details">
            <summary>内置指令</summary>
            <pre>{directions[kind]}</pre>
          </details>
        )}
        <label>
          {special ? '补充指令' : kind === 'manual' ? '人工确认要求' : '执行指令'}
          <textarea
            rows={3}
            value={prompt}
            maxLength={150000}
            onChange={e => type(e.target.value)}
            placeholder={
              kind === 'manual' ? '需要人工核对哪些内容？' : '描述要做什么、依据什么，以及如何判断完成。'
            }
          />
        </label>
        <label>
          资料输入
          <Select aria-label="资料输入" value={scope} onChange={e => setScope(e.target.value)}>
            <option value="default">按节点类型读取全局资料，并接收本阶段资料</option>
            <option value="all">读取全局资料和本阶段资料</option>
            <option value="none">不读取资料，只接收连线传入的内容</option>
          </Select>
        </label>
        {writable && (
          <label className="check-item">
            <input type="checkbox" checked={write} onChange={e => allow(e.target.checked)} />
            {kind === 'verify'
              ? '允许测试和构建工具生成产物，不能改动源码。'
              : '可写入项目文件，执行前需授权'}
          </label>
        )}
        {['test', 'build'].includes(kind) && (
          <p className="warning-block">此类节点需要写入项目。真实执行前会请求授权。</p>
        )}
        {hasChild && !s?.ticket && !!s?.deps.length && (
          <label className="check-item">
            <input type="checkbox" checked={reuse} onChange={e => reconnect(e.target.checked)} />
            移除时自动接续前后节点
          </label>
        )}
        {s?.status === 'running' && <p className="warning-block">当前节点正在运行，结束后可改动。</p>}
      </div>
    </Modal>
  )
}
export function Dependencies({ s, highlight }: { s: Step; highlight?: string }) {
  const { flow: w, open, act, confirm } = useStudio()
  const [from, select] = useState('')
  const blocked = new Set(branch(w, s.id))
  const available = w.steps.filter(n => !s.deps.includes(n.id) && !blocked.has(n))
  const close = () => open(null)
  async function link(id: string, remove = false, pass?: Pass) {
    if (
      invalidated(w, s.id).length &&
      !(await confirm({
        title: '变更依赖关系？',
        body: '当前节点与受影响的下游节点需要重新执行，原有记录会保留。',
        ok: '确定变更',
      }))
    )
      return
    await act(
      pass ? { type: 'route', from: id, to: s.id, pass } : { type: 'connect', from: id, to: s.id, remove },
    )
    select('')
  }
  return (
    <Modal
      title={'前置依赖 · ' + s.title}
      icon={Link2}
      sub="所有前置节点完成后才能执行。每条连线可以独立选择传递内容。"
      onClose={close}
      footer={
        <Button className="primary" onClick={close}>
          完成
        </Button>
      }
    >
      <div className="form">
        {s.deps.map(id => {
          const n = node(w, id)
          return (
            <div key={id} className={cn('row', 'route', highlight === id && 'highlighted')}>
              <Glyph s={n} size="sm" />
              <span className="grow ellipsis" title={title(w, n)}>
                {title(w, n)}
              </span>
              <StateTag s={n} w={w} />
              <Select
                aria-label={'传递内容 · ' + n.title}
                value={s.inputs?.[id] ?? (['ask', 'challenge'].includes(n.kind) ? 'history' : 'result')}
                onChange={e => link(id, false, e.target.value as Pass)}
              >
                <option value="result">只传产物</option>
                <option value="history">产物与本轮对话</option>
                <option value="order">仅控制顺序</option>
              </Select>
              {s.required?.includes(id) ? (
                <small title="在任务计划中调整">计划</small>
              ) : (
                <IconButton title="断开依赖" onClick={() => link(id, true)}>
                  <Trash2 />
                </IconButton>
              )}
            </div>
          )
        })}
        {!s.deps.length && <p className="hint">暂无前置节点，可以独立开始。</p>}
        {!!available.length && (
          <div className="row">
            <Select value={from} className="grow" onChange={e => select(e.target.value)}>
              <option value="">选择要连接的节点</option>
              {available.map(n => (
                <option key={n.id} value={n.id}>
                  {stagesOf(w)[n.phase]} / {title(w, n)}
                </option>
              ))}
            </Select>
            <Button disabled={!from} onClick={() => link(from)}>
              <Plus size={14} />
              添加依赖
            </Button>
          </div>
        )}
        <p className="hint">紫色连线包含本轮对话，虚线只控制先后顺序。可在节点的「上下文」里预览实际输入。</p>
      </div>
    </Modal>
  )
}
export function Feedback({ s }: { s: Step }) {
  const { flow: w, open, focus, act } = useStudio()
  const list = w.steps
    .filter(n => !n.merge && n !== s && n.status === 'done' && branch(w, n.id).includes(s))
    .reverse()
  const [id, select] = useState(
    list.find(
      n =>
        (s.kind === 'sign' && n.kind === 'spec') ||
        (s.kind === 'review' && s.ticket && n.id === s.ticket + '-build'),
    )?.id ??
      list[0]?.id ??
      '',
  )
  const [reason, type] = useState('')
  const close = () => open(null)
  async function send() {
    await act({ type: 'feedback', id: s.id, target: id, text: reason })
    close()
    focus(id)
  }
  return (
    <Modal
      title="退回修改"
      icon={Undo2}
      onClose={close}
      footer={
        <>
          <Button onClick={close}>取消</Button>
          <Button className="primary" disabled={!reason.trim() || !id} onClick={send}>
            退回节点
          </Button>
        </>
      }
    >
      <div className="form">
        <label>
          退回到
          <Select value={id} onChange={e => select(e.target.value)}>
            {list.map(s => (
              <option key={s.id} value={s.id}>
                {title(w, s)}
              </option>
            ))}
          </Select>
        </label>
        <label>
          修改意见
          <textarea
            autoFocus
            value={reason}
            maxLength={150000}
            onChange={e => type(e.target.value)}
            placeholder="哪些行为不符合预期？请描述可重现的场景。"
            rows={5}
          />
        </label>
        {id && (
          <div className="warning-block">
            将重新打开此节点，影响 {Math.max(0, invalidated(w, id).length - 1)}{' '}
            个已有进展的下游节点。意见会加入它的下一次输入。代码不会自动回滚。
          </div>
        )}
      </div>
    </Modal>
  )
}
