import { useState } from 'react'
import {
  ArrowLeft,
  CirclePlus,
  Copy,
  Pencil,
  RotateCcw,
  Trash2,
  UserRound,
  Bot as BotIcon,
} from 'lucide-react'
import { personaSchema, skills, type Persona, type Settings, type Skill } from '../shared/types'
import { builtinDefinitions, isBuiltin, personas } from '../shared/bots'
import { Button, IconButton, Select, useStudio } from './ui'

export function Personas({
  value,
  save,
  draft,
  edit,
  createBot,
}: {
  value: Settings
  save: (v: Settings) => Promise<void>
  draft?: Persona
  edit: (v?: Persona) => void
  createBot: (v: Persona) => void
}) {
  const { toast, confirm } = useStudio()
  const [busy, setBusy] = useState(false)
  const cards = personas(value)
  const bots = [...value.bots.filter(b => !isBuiltin(b)), ...builtinDefinitions(value)]
  const links = (id: string) => bots.filter(b => b.roleId === id)
  const without = (id: string) => value.personas.filter(p => p.id !== id)
  function add(p?: Persona) {
    edit(
      p
        ? { ...p, id: crypto.randomUUID(), name: (p.name + ' 副本').slice(0, 90) }
        : { id: crypto.randomUUID(), name: '', role: '', instructions: '' },
    )
  }
  async function store() {
    const check = personaSchema.safeParse(draft)
    if (!check.success) return toast('请填写角色名称和职责。', true)
    const p = check.data
    if (cards.some(other => other.id !== p.id && other.name.toLowerCase() === p.name.toLowerCase()))
      return toast('该角色名称已被使用。', true)
    setBusy(true)
    try {
      await save({ ...value, personas: [p, ...without(p.id)] })
      edit()
    } finally {
      setBusy(false)
    }
  }
  async function remove(p: Persona) {
    const builtin = isBuiltin(p)
    if (!builtin && links(p.id).length) return toast('请先为关联的 Bot 更换角色。', true)
    if (
      !(await confirm({
        title: (builtin ? '还原' : '删除') + '「' + p.name + '」？',
        body: builtin
          ? '关联的 Bot 将使用内置角色指令。现有节点和对话保持原样。'
          : '不会改动已分配的节点和已有对话。',
        ok: builtin ? '还原角色' : '删除角色',
        danger: !builtin,
      }))
    )
      return
    await save({ ...value, personas: without(p.id) })
  }
  if (draft) {
    const users = links(draft.id)
    return (
      <>
        <div className="row">
          <IconButton title="返回角色库" onClick={() => edit()}>
            <ArrowLeft size={16} />
          </IconButton>
          <h2 className="grow">{cards.some(p => p.id === draft.id) ? '编辑角色' : '新建角色'}</h2>
          <Button
            className="primary"
            onClick={store}
            disabled={busy || !draft.name.trim() || !draft.role.trim()}
          >
            保存角色
          </Button>
        </div>
        <div className="field-grid">
          <label>
            角色名称
            <input
              aria-label="角色名称"
              autoFocus
              placeholder="例如 接口审查"
              value={draft.name}
              maxLength={90}
              onChange={e => edit({ ...draft, name: e.target.value })}
            />
          </label>
          <label>
            职责
            <input
              aria-label="角色职责"
              placeholder="例如 API 兼容性审查员"
              value={draft.role}
              maxLength={90}
              onChange={e => edit({ ...draft, role: e.target.value })}
            />
          </label>
        </div>
        <label>
          角色指令
          <textarea
            aria-label="角色指令"
            rows={7}
            maxLength={16000}
            value={draft.instructions}
            onChange={e => edit({ ...draft, instructions: e.target.value })}
            placeholder="例如 对比前后版本，指出会破坏客户端兼容性的改动，并给出证据。"
          />
        </label>
        <label>
          附加 Matt 技能
          <Select
            value={draft.skill || ''}
            aria-label="角色技能"
            onChange={e => edit({ ...draft, skill: (e.target.value || undefined) as Skill | undefined })}
          >
            <option value="">沿用节点技能</option>
            {skills.map(s => (
              <option key={s}>{s}</option>
            ))}
          </Select>
        </label>
        <p className="hint">角色只定义职责、指令和技能。沙箱使用自己的技能清单。</p>
        {!!users.length && (
          <div className="installer-box">
            <b>保存后将更新 {users.length} 个 Bot</b>
            <span>{users.map(b => b.name).join('、')}</span>
            <small>只影响之后的分配，已创建的节点和对话保持原样。</small>
          </div>
        )}
      </>
    )
  }
  function item(p: Persona) {
    const fixed = isBuiltin(p)
    const count = links(p.id).length
    return (
      <div key={p.id} className="library-item">
        <span className="glyph violet">
          <UserRound size={17} />
        </span>
        <div className="grow">
          <div className="row">
            <strong className="ellipsis">{p.name}</strong>
            <small className="ellipsis">{p.role}</small>
          </div>
          <p className="ellipsis" title={p.instructions}>
            {p.instructions || '未附加指令'}
          </p>
          <div className="library-meta">
            {count} 个 Bot 使用{p.skill && <span>{p.skill}</span>}
          </div>
        </div>
        <IconButton title={'用 ' + p.name + ' 创建 Bot'} onClick={() => createBot(p)}>
          <BotIcon size={16} />
        </IconButton>
        <IconButton title={'复制 ' + p.name} onClick={() => add(p)}>
          <Copy size={15} />
        </IconButton>
        <IconButton title={'编辑 ' + p.name} onClick={() => edit(p)}>
          <Pencil size={15} />
        </IconButton>
        {(!fixed || value.personas.some(r => r.id === p.id)) && (
          <IconButton title={(fixed ? '还原 ' : '移除 ') + p.name} onClick={() => remove(p)}>
            {fixed ? <RotateCcw size={15} /> : <Trash2 size={15} />}
          </IconButton>
        )}
      </div>
    )
  }
  return (
    <>
      <div className="row">
        <h2 className="grow">角色库</h2>
        <Button className="primary" onClick={() => add()}>
          <CirclePlus size={15} />
          新建角色
        </Button>
      </div>
      <p className="hint">在这里定义工作职责。同一个角色可以交给多个 Bot，用不同的 Agent 或模型执行。</p>
      {cards.some(p => !isBuiltin(p)) && (
        <div>
          <h4>我的角色</h4>
          {cards.filter(p => !isBuiltin(p)).map(item)}
        </div>
      )}
      <div>
        <h4>内置角色</h4>
        {cards.filter(isBuiltin).map(item)}
      </div>
    </>
  )
}
