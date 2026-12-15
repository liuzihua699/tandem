import { useEffect, useState } from 'react'
import {
  ArrowRight,
  ArrowDown,
  ArrowUp,
  BookMarked,
  Boxes,
  Check,
  CirclePlus,
  CopyPlus,
  Download,
  Files,
  LayoutTemplate,
  ListTree,
  PenLine,
  Plus,
  Star,
  Trash2,
  Upload,
  Workflow as FlowIcon,
  SquareDashed,
} from 'lucide-react'
import { describeExecution } from '../shared/execution'
import { maxStages, names, roles, roleNames } from '../shared/types'
import type { Blueprint, TemplateInfo } from '../shared/types'
import { stagesOf, taskPhaseOf } from '../shared/workflow'
import { blankId, defaultId, capture } from '../shared/templates'
import { STEP, api, cn, Button, Empty, IconButton, Modal, Select, useStudio, when } from './ui'

export function TemplatePicker({ value, change }: { value: string; change: (t: TemplateInfo) => void }) {
  const { templates } = useStudio()
  const selected = templates.find(t => t.id === value) ?? templates[0]
  return (
    <div className="field">
      <div className="row">
        <b className="grow">流程编排</b>
        <small>创建后可自由增删节点、阶段与连线</small>
      </div>
      <div className="template-options">
        {templates.slice(0, 2).map(t => {
          const Icon = t.id === blankId ? SquareDashed : FlowIcon
          return (
            <button
              type="button"
              key={t.id}
              className={cn('preset', value === t.id && 'picked')}
              aria-pressed={value === t.id}
              onClick={() => change(t)}
            >
              <Icon size={20} />
              <span className="grow">
                <b>{t.name}</b>
                <small>
                  {t.id === blankId
                    ? '从零设计自己的流程'
                    : t.stages.length + ' 个阶段 · ' + t.count + ' 个基础节点'}
                </small>
              </span>
              {value === t.id && <Check size={16} />}
            </button>
          )
        })}
      </div>
      {templates.length > 2 && (
        <Select
          aria-label="我的模板"
          value={selected.updated ? selected.id : ''}
          onChange={e => change(templates.find(t => t.id === e.target.value) ?? templates[0])}
        >
          <option value="" disabled>
            选择我的模板…
          </option>
          {templates.slice(2).map(t => (
            <option key={t.id} value={t.id}>
              {t.name} · {t.stages.length} 个阶段 · {t.count} 个节点
            </option>
          ))}
        </Select>
      )}
      {selected.updated && (
        <p className="hint">
          {selected.description}{' '}
          {selected.writable > 0 ? '包含 ' + selected.writable + ' 个可写节点，请核对指令。' : ''}
        </p>
      )}
    </div>
  )
}

export function Templates({ initial }: { initial?: string }) {
  const { settings, templates, defaultTemplate, open, confirm, sync, toast, flow, surface } = useStudio()
  const hasCanvas = surface === 'flow' && !flow.chat
  const [id, choose] = useState(initial || defaultTemplate)
  const [graph, load] = useState<Blueprint>()
  const [search, setSearch] = useState('')
  const item = templates.find(t => t.id === id) ?? templates[0]
  useEffect(() => {
    let disposed = false
    load(undefined)
    void api<Blueprint>({ cmd: 'template', id: item.id }).then(t => {
      if (!disposed) load(t)
    })
    return () => {
      disposed = true
    }
  }, [item.id, item.updated])
  async function remove() {
    if (
      !(await confirm({
        title: '删除模板「' + item.name + '」？',
        body: '已创建的工作流、资料和执行记录不受影响。',
        danger: true,
        ok: '删除模板',
      }))
    )
      return
    await api({ cmd: 'deleteTemplate', id: item.id })
    choose(defaultId)
    await sync()
    toast('已删除模板')
  }
  async function read() {
    const next = await api<string | null>({ cmd: 'importTemplate' })
    if (next) {
      await sync()
      choose(next)
      setSearch('')
      toast('已导入为独立模板。请在使用前核对指令和写入权限。')
    }
  }
  async function write() {
    const saved = await api<string | null>({ cmd: 'exportTemplate', id: item.id })
    if (saved) toast('已导出到 ' + saved)
  }
  async function pin() {
    await api({ cmd: 'defaultTemplate', id: item.id })
    await sync()
    toast('新建需求时默认使用「' + item.name + '」')
  }
  const row = (t: TemplateInfo) => {
    const Icon = t.id === blankId ? SquareDashed : t.id === defaultId ? FlowIcon : Boxes
    return (
      <button
        key={t.id}
        className={cn('choice', t.id === item.id && 'picked')}
        title={t.name}
        onClick={() => choose(t.id)}
      >
        <Icon size={16} />
        <span className="grow ellipsis">{t.name}</span>
        {defaultTemplate === t.id && <Star size={13} fill="currentColor" />}
      </button>
    )
  }
  return (
    <Modal
      title="流程编排"
      sub="每次使用都会生成独立副本。编辑模板不会改变已有工作流。"
      size="large template-browser"
      icon={LayoutTemplate}
      onClose={() => open(null)}
      footer={
        <>
          <Button onClick={read}>
            <Upload size={15} />
            导入 JSON
          </Button>
          <Button onClick={write}>
            <Download size={15} />
            导出模板
          </Button>
          <span className="grow" />
          <Button disabled={!graph} onClick={() => graph && open({ name: 'designer', id: item.id, graph })}>
            <PenLine size={15} />
            编辑编排
          </Button>
          <Button className="primary" onClick={() => open({ name: 'new', template: item.id })}>
            使用此模板
            <ArrowRight size={15} />
          </Button>
        </>
      }
    >
      <div className="split">
        <div className="choice-list">
          <h4>内置模板</h4>
          {templates.slice(0, 2).map(row)}
          <h4>
            我的模板<small>{templates.length - 2}</small>
          </h4>
          {templates.length > 6 && (
            <input placeholder="搜索模板…" value={search} onChange={e => setSearch(e.target.value)} />
          )}
          {templates
            .filter(t => t.updated && t.name.toLowerCase().includes(search.trim().toLowerCase()))
            .map(row)}
          {templates.length === 2 && (
            <p className="hint template-hint">从空白画布开始，也可以把正在用的流程保存下来。</p>
          )}
          {hasCanvas && (
            <Button className="fill small" onClick={() => open({ name: 'saveTemplate' })}>
              <CopyPlus size={14} />
              保存当前流程为模板
            </Button>
          )}
        </div>
        <div className="choice-detail" key={item.id}>
          <div className="row">
            <h2 className="grow path">{item.name}</h2>
            <Button onClick={pin} disabled={defaultTemplate === item.id} className="small subtle">
              <Star size={14} fill={defaultTemplate === item.id ? 'currentColor' : 'none'} />
              {defaultTemplate === item.id ? '默认模板' : '设为默认'}
            </Button>
            {item.updated && (
              <IconButton title="删除模板" onClick={remove}>
                <Trash2 size={15} />
              </IconButton>
            )}
          </div>
          {item.description && <p className="recipe-description">{item.description}</p>}
          <div className="recipe-meta">
            <span>{item.stages.length} 个阶段</span>
            <span>{item.count} 个节点</span>
            {item.writable > 0 && <span className="warn-text">{item.writable} 个可写</span>}
            {item.updated && <small>{when(item.updated)} 更新</small>}
          </div>
          {graph &&
            (!graph.steps.length ? (
              <Empty title="自由编排" icon={SquareDashed}>
                <p>从 AI 节点、人工确认或 Matt 技能开始。阶段和执行顺序由你决定。</p>
              </Empty>
            ) : (
              graph.stages.map((label, i) => (
                <div className="recipe-stage" key={i}>
                  <div className="row">
                    <b>{String(i + 1).padStart(2, '0')}</b>
                    <h3>{label}</h3>
                  </div>
                  {graph.steps
                    .filter(s => s.phase === i)
                    .map(s => {
                      const { icon: Icon, tone } = STEP[s.kind]
                      return (
                        <details className="recipe-step" key={s.id}>
                          <summary>
                            <span className={cn('glyph sm', tone)}>
                              <Icon size={15} />
                            </span>
                            <span className="grow ellipsis">{s.title}</span>
                            {s.skill && <small className="ellipsis">{s.skill}</small>}
                            <span className="recipe-agent ellipsis">
                              {['manual', 'sign', 'meeting', 'accept'].includes(s.kind)
                                ? '人工'
                                : s.bot?.name || (s.agent ? names[s.agent] : '跟随流程')}
                            </span>
                          </summary>
                          <p>
                            前置依赖　
                            {s.deps.map(id => graph.steps.find(n => n.id === id)?.title).join('、') || '无'}
                          </p>
                          <p>
                            {s.write || ['test', 'build'].includes(s.kind) ? '可写入项目' : '只读'} ·{' '}
                            {s.bot?.role && s.bot.role + ' · '}
                            {s.agent || s.bot?.agent
                              ? describeExecution(settings, s)
                              : '按节点职责使用当前 Bot 配置'}
                          </p>
                          {s.bot?.instructions && <p>角色指令　{s.bot.instructions}</p>}
                          {roles.map(k => {
                            const role = s.roles?.[k]
                            return role ? (
                              <p key={k}>
                                {roleNames[k]}　{role.bot?.name && role.bot.name + ' · '}
                                {describeExecution(settings, role)}
                              </p>
                            ) : null
                          })}
                          <pre>{s.prompt || STEP[s.kind].role}</pre>
                        </details>
                      )
                    })}
                  {!graph.steps.some(s => s.phase === i) && (
                    <p className="hint">
                      {graph.taskPhase === i && graph.steps.some(s => s.kind === 'plan')
                        ? '按交付项展开，默认每项一次实施与自测'
                        : '空阶段'}
                    </p>
                  )}
                </div>
              ))
            ))}
          {hasCanvas && item.updated && (
            <Button className="small" onClick={() => open({ name: 'saveTemplate', id: item.id })}>
              用「<span className="ellipsis">{flow.name}</span>」更新此模板
            </Button>
          )}
        </div>
      </div>
    </Modal>
  )
}
export function SaveTemplate({ id }: { id?: string }) {
  const { flow: w, surface, templates, sync, confirm, open, toast } = useStudio()
  const [target, setTarget] = useState(id || '')
  const selected = templates.find(t => t.id === target)
  const [name, set] = useState((selected?.name || w.name).slice(0, 90))
  const [desc, describe] = useState(selected?.description || '')
  const [busy, wait] = useState(false)
  async function save() {
    if (
      selected &&
      !(await confirm({
        title: '更新模板「' + selected.name + '」？',
        body: '会用当前画布覆盖模板定义。已经创建的工作流保持不变。',
        ok: '更新模板',
      }))
    )
      return
    wait(true)
    try {
      const key = await api<string>(
        surface === 'designer'
          ? { cmd: 'saveBlueprint', graph: capture(w, name, desc), id: target || undefined }
          : { cmd: 'saveTemplate', flow: w.id, id: target || undefined, name, description: desc },
      )
      await sync()
      open({ name: 'templates', id: key })
      toast('已保存模板「' + name.trim() + '」')
    } finally {
      wait(false)
    }
  }
  const count = w.steps.filter(s => !s.ticket).length
  return (
    <Modal
      title="保存为模板"
      sub={w.name + ' · ' + stagesOf(w).length + ' 个阶段 · ' + count + ' 个基础节点'}
      icon={BookMarked}
      onClose={() => open(null)}
      footer={
        <>
          <Button onClick={() => open(null)}>取消</Button>
          <Button className="primary" disabled={busy || !name.trim()} onClick={save}>
            {target ? '更新模板' : '保存模板'}
          </Button>
        </>
      }
    >
      <div className="form">
        {templates.length > 2 && (
          <label>
            保存方式
            <Select
              value={target}
              onChange={e => {
                setTarget(e.target.value)
                const t = templates.find(t => t.id === e.target.value)
                set(t?.name || w.name.slice(0, 90))
                describe(t?.description || '')
              }}
            >
              <option value="">另存为新模板</option>
              {templates.slice(2).map(t => (
                <option key={t.id} value={t.id}>
                  更新 · {t.name}
                </option>
              ))}
            </Select>
          </label>
        )}
        <label>
          模板名称
          <input autoFocus maxLength={90} value={name} onChange={e => set(e.target.value)} />
        </label>
        <label>
          适用场景 <small>可选</small>
          <textarea
            rows={3}
            maxLength={360}
            value={desc}
            onChange={e => describe(e.target.value)}
            placeholder="例如，合入前做一次独立代码审查和回归验证。"
          />
        </label>
        <div className="decision">
          <Files size={17} />
          <div>
            <b>保留编排和执行配置</b>
            <p>
              包含阶段、节点、连线、位置、指令、Matt 技能、Bot
              角色与指令、执行器、模型和动态任务分工。目录、资料、对话、产出与授权留在原需求。导出前请检查角色指令是否包含敏感内容。
            </p>
          </div>
        </div>
        <p className="hint">
          {w.tickets.length > 0 ? '已展开的开发任务不会带入模板，新流程会重新拆分。' : ''}
          请检查节点指令中是否含有私密内容。
        </p>
      </div>
    </Modal>
  )
}

type Stage = { name: string; from?: number; key: string }
export function Stages() {
  const { flow: w, act, open, toast, confirm, changePhase, phase } = useStudio()
  const [rows, set] = useState<Stage[]>(() =>
    stagesOf(w).map((name, from) => ({ name, from, key: String(from) })),
  )
  const [target, select] = useState(String(taskPhaseOf(w) ?? 0))
  const taskIndex = Math.max(
    0,
    rows.findIndex(r => r.key === target),
  )
  const hasPlan = w.steps.some(n => n.kind === 'plan')
  const valid = rows.every(r => r.name.trim()) && new Set(rows.map(r => r.name.trim())).size === rows.length
  function move(i: number, d: number) {
    const next = [...rows]
    next.splice(i + d, 0, ...next.splice(i, 1))
    set(next)
  }
  function add() {
    let index = rows.length + 1
    while (rows.some(n => n.name === '阶段 ' + index)) index++
    set([...rows, { name: '阶段 ' + index, key: crypto.randomUUID() }])
    requestAnimationFrame(() => {
      const field = document.querySelector<HTMLInputElement>('.stage-editor .stage-field:last-child input')
      field?.focus()
      field?.select()
    })
  }
  async function save() {
    const removed = stagesOf(w).flatMap((label, i) =>
      rows.some(r => r.from === i) ||
      (!w.steps.some(s => s.phase === i) && !w.materials.some(m => m.phase === i))
        ? []
        : [label + ' → ' + rows[Math.min(i, rows.length - 1)].name],
    )
    if (
      removed.length &&
      !(await confirm({
        title: '合并移除阶段的内容？',
        body:
          removed.join('\n') +
          '\n\n节点与资料将一起移入对应阶段。资料范围改变的节点和下游将需要重跑，对话及旧产出保留。',
        ok: '确认合并',
      }))
    )
      return
    const updated = await act({
      type: 'stages',
      stages: rows.map(({ from, name }) => ({ from, name })),
      taskPhase: hasPlan ? taskIndex : undefined,
    })
    open(null)
    const selection = rows.findIndex(r => r.from === phase)
    changePhase(phase === 'all' || selection < 0 ? 'all' : selection)
    toast('已保存 ' + stagesOf(updated).length + ' 个阶段，执行顺序由连线决定')
  }
  return (
    <Modal
      title="编排阶段"
      icon={ListTree}
      sub="阶段用于组织节点、资料与产物。移动阶段不会改变连线。"
      onClose={() => open(null)}
      footer={
        <>
          <Button className="subtle" onClick={add} disabled={rows.length >= maxStages}>
            <Plus size={15} />
            添加阶段
          </Button>
          <span className="grow" />
          <Button onClick={() => open(null)}>取消</Button>
          <Button className="primary" disabled={!valid} onClick={save}>
            保存阶段
          </Button>
        </>
      }
    >
      <div className="form">
        <div className="stage-editor">
          {rows.map((r, i) => (
            <div key={r.key} className="stage-field">
              <b>{i + 1}</b>
              <input
                aria-label={'阶段名称 ' + (i + 1)}
                maxLength={40}
                value={r.name}
                onChange={e => set(rows.map((n, j) => (j === i ? { ...n, name: e.target.value } : n)))}
              />
              <small>{w.steps.filter(n => n.phase === r.from).length} 个节点</small>
              <IconButton title="上移阶段" disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp size={14} />
              </IconButton>
              <IconButton title="下移阶段" disabled={i === rows.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown size={14} />
              </IconButton>
              <IconButton
                title="移除阶段"
                disabled={rows.length === 1}
                onClick={() => set(rows.filter(n => n !== r))}
              >
                <Trash2 size={14} />
              </IconButton>
            </div>
          ))}
        </div>
        {!valid && <p className="warn-text">请填写不重复的阶段名称。</p>}
        {hasPlan && (
          <label>
            拆分后的开发任务放到
            <Select value={rows[taskIndex].key} onChange={e => select(e.target.value)}>
              {rows.map(r => (
                <option key={r.key} value={r.key}>
                  {r.name}
                </option>
              ))}
            </Select>
          </label>
        )}
        <div className="row hint">
          <CirclePlus size={15} />
          可在节点设置里单独调整所属阶段，或在全流程画布上跨阶段连线。
        </div>
      </div>
    </Modal>
  )
}
