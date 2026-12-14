import { useState } from 'react'
import {
  ArrowLeft,
  Bot as BotIcon,
  CirclePlus,
  Copy,
  MessageSquarePlus,
  Pencil,
  Settings2,
  Trash2,
} from 'lucide-react'
import { names, skills, botSchema, profileSchema } from '../shared/types'
import type { Agent, Bot, Settings, Profile, Skill } from '../shared/types'
import { botList, builtinBots, isBuiltin, profileName } from '../shared/bots'
import { BindingFields, AgentSelect, ModelField, SandboxSelect } from './Agents'
import { Button, IconButton, Select, AgentIcon, useStudio } from './ui'

type Save = (next: Settings) => Promise<void>
type Props<T> = {
  value: Settings
  save: Save
  draft?: T
  edit: (next?: T) => void
  configure: (agent: Agent) => void
}
const uuid = () => crypto.randomUUID()
function without<T extends { id: string }>(list: T[], id: string) {
  return list.filter(v => v.id !== id)
}

export function BotLibrary({ value, save, draft, edit, configure }: Props<Bot>) {
  const { confirm, newChat, toast } = useStudio()
  const [busy, wait] = useState(false)
  const list = value.bots
  const custom = list.filter(b => !isBuiltin(b))
  const exists = list.some(b => b.id === draft?.id) || (!!draft && isBuiltin(draft))
  function create(b?: Bot) {
    edit(
      b
        ? { ...b, id: uuid(), agent: b.agent || value.defaultAgent, name: (b.name + ' 副本').slice(0, 90) }
        : {
            name: '',
            id: uuid(),
            agent: value.defaultAgent,
            model: value.agents[value.defaultAgent].model,
            role: '',
            instructions: '',
          },
    )
  }
  async function store() {
    if (!draft || busy) return
    const parsed = botSchema.safeParse(draft)
    if (!parsed.success) return toast('请填写名称、角色和有效的执行参数。', true)
    const b = parsed.data
    if (!b.agent) return toast('请给 Bot 指定 Agent', true)
    if ([...list, ...botList].some(x => x.id !== b.id && x.name.toLowerCase() === b.name.toLowerCase()))
      return toast('这个 Bot 名称已被使用，请换一个。', true)
    wait(true)
    try {
      await save({ ...value, bots: [b, ...without(list, b.id)] })
      edit(undefined)
    } finally {
      wait(false)
    }
  }
  async function remove(b: Bot) {
    if (
      await confirm({
        title: '移除「' + b.name + '」？',
        body: '已分配的节点、流程编排及对话会继续使用原配置。',
        ok: '移除 Bot',
        danger: true,
      })
    )
      await save({ ...value, bots: without(list, b.id) })
  }
  function item(b: Bot, fixed = false) {
    const a = b.agent || value.defaultAgent
    return (
      <div className="library-item" key={b.id}>
        <span className="glyph violet">
          <BotIcon size={17} />
        </span>
        <div className="grow">
          <div className="row">
            <strong className="ellipsis">{b.name}</strong>
            <small className="ellipsis">{b.role}</small>
          </div>
          <p className="ellipsis" title={b.instructions}>
            {b.instructions || b.role}
          </p>
          <div className="library-meta">
            <AgentIcon agent={a} size={13} />
            {[
              b.profile,
              names[a],
              b.model || 'CLI 默认模型',
              b.sandbox
                ? '沙箱 · ' + (value.sandboxes.find(v => v.id === b.sandbox)?.name || '不可用')
                : '常规',
            ]
              .filter(Boolean)
              .join(' · ')}
            {b.skill && <span>{b.skill}</span>}
          </div>
        </div>
        <IconButton
          title={'与 ' + b.name + ' 对话'}
          onClick={() => newChat({ agent: a, bot: b, model: b.model, root: '' })}
        >
          <MessageSquarePlus size={15} />
        </IconButton>
        <IconButton title={'复制 ' + b.name} onClick={() => create(b)}>
          <Copy size={15} />
        </IconButton>
        {fixed && (
          <IconButton title={'编辑 ' + b.name} onClick={() => edit(b)}>
            <Pencil size={15} />
          </IconButton>
        )}
        {!fixed && (
          <>
            <IconButton title={'编辑 ' + b.name} onClick={() => edit(b)}>
              <Pencil size={15} />
            </IconButton>
            <IconButton title={'移除 ' + b.name} onClick={() => remove(b)}>
              <Trash2 size={15} />
            </IconButton>
          </>
        )}
      </div>
    )
  }
  if (draft)
    return (
      <>
        <div className="row">
          <IconButton title="返回 Bot 列表" onClick={() => edit(undefined)}>
            <ArrowLeft size={16} />
          </IconButton>
          <h2 className="grow">{exists ? '编辑 Bot' : '新建 Bot'}</h2>
          <Button
            className="primary"
            onClick={store}
            disabled={busy || !draft.name.trim() || !draft.role.trim()}
          >
            保存 Bot
          </Button>
        </div>
        <div className="field-grid">
          <label>
            Bot 名称
            <input
              autoFocus
              aria-label="Bot 名称"
              maxLength={90}
              placeholder="例如 后端 CR"
              value={draft.name}
              onChange={e => edit({ ...draft, name: e.target.value })}
            />
          </label>
          <label>
            角色
            <input
              aria-label="Bot 角色"
              maxLength={90}
              placeholder="例如 Java 代码审查员"
              value={draft.role}
              onChange={e => edit({ ...draft, role: e.target.value })}
            />
          </label>
        </div>
        <BindingFields
          source={value}
          value={{ bot: draft, agent: draft.agent, model: draft.model }}
          update={v => edit(v.bot)}
          showBot={false}
          inherit={false}
          quick={false}
          configure={configure}
          modelLabel="Bot 模型"
        />
        <label>
          角色指令
          <textarea
            rows={5}
            aria-label="角色指令"
            maxLength={16000}
            placeholder="写清这个角色的职责、约束和输出标准，例如只报告能复现的问题，标明文件和行号。"
            value={draft.instructions}
            onChange={e => edit({ ...draft, instructions: e.target.value })}
          />
        </label>
        <label>
          附加 Matt 技能
          <Select
            aria-label="Bot 技能"
            disabled={!!draft.sandbox}
            value={draft.skill || ''}
            onChange={e => edit({ ...draft, skill: (e.target.value || undefined) as Skill | undefined })}
          >
            <option value="">沿用节点技能</option>
            {skills.map(k => (
              <option key={k}>{k}</option>
            ))}
          </Select>
        </label>
        <p className="hint">
          保存后可在独立对话、节点和动态分工中选择。节点决定写入权限和交付格式。已有节点保留分配时的版本，重新分配即可使用更新。
        </p>
      </>
    )
  return (
    <>
      <div className="row">
        <h2 className="grow">Bots</h2>
        <Button className="primary" onClick={() => create()}>
          <CirclePlus size={15} />
          新建 Bot
        </Button>
      </div>
      <p className="hint">
        节点由 Bot 执行。每个 Bot 绑定一个 Agent、模型及运行环境。不同节点只继承明确传入的上下文，复用同一个
        Bot 也不会共享聊天记录。
      </p>
      {!!custom.length && (
        <div>
          <h4>我的 Bot</h4>
          {custom.map(b => item(b))}
        </div>
      )}
      <div>
        <h4>内置 Bot · 编辑后用于新节点</h4>
        {builtinBots(value).map(b => item(b, true))}
      </div>
    </>
  )
}
export function Profiles({ value, save, draft, edit, configure }: Props<Profile>) {
  const { confirm, toast, newChat, probes } = useStudio()
  const [busy, wait] = useState(false)
  const list = value.profiles
  async function store() {
    if (!draft || busy) return
    const parsed = profileSchema.safeParse(draft)
    if (!parsed.success) return toast('请检查执行器名称和模型 ID。', true)
    const p = parsed.data
    if (list.some(x => x.id !== p.id && x.name.toLowerCase() === p.name.toLowerCase()))
      return toast('执行器名称已被使用。', true)
    const linked = value.bots.filter(b =>
      b.profileId ? b.profileId === p.id : list.some(prev => prev.id === p.id && prev.name === b.profile),
    )
    if (
      linked.length &&
      !(await confirm({
        title: '更新关联的 ' + linked.length + ' 个 Bot？',
        body: '这些 Bot 会使用新的执行器配置。已分配的节点与已有对话保持原样。',
        ok: '保存并更新',
      }))
    )
      return
    const bots = value.bots.map(b =>
      linked.includes(b)
        ? { ...b, agent: p.agent, model: p.model, sandbox: p.sandbox, profileId: p.id, profile: p.name }
        : b,
    )
    wait(true)
    try {
      await save({ ...value, bots, profiles: [p, ...without(list, p.id)] })
      edit(undefined)
    } finally {
      wait(false)
    }
  }
  async function remove(p: Profile) {
    if (
      await confirm({
        title: '移除「' + p.name + '」？',
        body: '保留关联 Bot 的 Agent 与模型设置，不会卸载 CLI。',
        ok: '移除方案',
        danger: true,
      })
    )
      await save({
        ...value,
        profiles: without(list, p.id),
        bots: value.bots.map(b =>
          (b.profileId ? b.profileId === p.id : b.profile === p.name)
            ? { ...b, profile: undefined, profileId: undefined }
            : b,
        ),
      })
  }
  if (draft)
    return (
      <>
        <div className="row">
          <IconButton title="返回执行器列表" onClick={() => edit(undefined)}>
            <ArrowLeft size={16} />
          </IconButton>
          <h2 className="grow">配置执行器</h2>
        </div>
        <label>
          执行器名称
          <input
            autoFocus
            aria-label="执行器名称"
            maxLength={90}
            placeholder="例如 快速审查"
            value={draft.name}
            onChange={e => edit({ ...draft, name: e.target.value })}
          />
        </label>
        <label>
          Agent
          <AgentSelect
            value={draft.agent}
            label="方案 Agent"
            change={a => edit({ ...draft, agent: a!, sandbox: undefined, model: value.agents[a!].model })}
          />
        </label>
        <SandboxSelect
          lib={value}
          agent={draft.agent}
          value={draft.sandbox}
          change={id => edit({ ...draft, sandbox: id, model: id ? '' : value.agents[draft.agent].model })}
        />
        {!draft.sandbox && probes[draft.agent] && !probes[draft.agent]?.ok && (
          <div>
            <button className="text-action" onClick={() => configure(draft.agent)}>
              下载与配置 {names[draft.agent]}
            </button>
          </div>
        )}
        <div className="field">
          <b>模型</b>
          <ModelField
            key={draft.agent + (draft.sandbox ?? '')}
            sandbox={draft.sandbox}
            agent={draft.agent}
            label="方案模型"
            value={draft.model}
            change={model => edit({ ...draft, model })}
            lookup
            cfg={value.agents[draft.agent]}
          />
        </div>
        <p className="hint">
          模型可以从列表选择或手动输入。留空时跟随该 Agent 的默认模型。可用性由 CLI 的服务商和登录账户决定。
        </p>
        <div>
          <Button className="primary" disabled={busy || !draft.name.trim()} onClick={store}>
            保存执行器
          </Button>
        </div>
      </>
    )
  return (
    <>
      <div className="row">
        <h2 className="grow">执行器方案</h2>
        <Button
          className="primary"
          onClick={() => edit({ id: uuid(), name: '', agent: value.defaultAgent, model: '' })}
        >
          <CirclePlus size={15} />
          新建执行器
        </Button>
      </div>
      <p className="hint">
        把常用的 Agent 和模型保存为可复用的方案。同一 Agent 可以有多个方案，供不同 Bot、节点或对话选择。
      </p>
      {!list.length && (
        <div className="decision">
          <Settings2 size={17} />
          <div>
            <b>还没有自定义方案</b>
            <p>
              例如为 Claude Code 保存“快速规划”和“深度审查”，分别使用 sonnet 和 opus。也可直接选用下方的
              Agent。
            </p>
          </div>
        </div>
      )}
      <div>
        {list.map(p => (
          <div key={p.id} className="library-item">
            <span className="glyph blue">
              <AgentIcon agent={p.agent} size={18} />
            </span>
            <div className="grow">
              <strong>{p.name}</strong>
              <p className="ellipsis">
                {profileName(p).slice(p.name.length + 3)}
                {p.sandbox && ' · ' + (value.sandboxes.find(s => s.id === p.sandbox)?.name ?? '沙箱不可用')}
              </p>
            </div>
            <IconButton
              title={'使用 ' + p.name + ' 对话'}
              onClick={() => newChat({ root: '', agent: p.agent, model: p.model, sandbox: p.sandbox })}
            >
              <MessageSquarePlus size={16} />
            </IconButton>
            <IconButton title={'编辑 ' + p.name} onClick={() => edit(p)}>
              <Pencil size={15} />
            </IconButton>
            <IconButton title={'移除 ' + p.name} onClick={() => remove(p)}>
              <Trash2 size={15} />
            </IconButton>
          </div>
        ))}
      </div>
    </>
  )
}
