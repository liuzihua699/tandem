import { useState } from 'react'
import {
  ArrowLeft,
  Bot as BotIcon,
  CirclePlus,
  Copy,
  MessageSquarePlus,
  Pencil,
  Settings2,
  Star,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import { skills, botSchema, profileSchema } from '../shared/types'
import type { Agent, Bot, Settings, Profile, Skill } from '../shared/types'
import {
  botList,
  builtinDefinitions,
  isBuiltin,
  profileExecution,
  withPersona,
  resolvedBot,
  personas,
} from '../shared/bots'
import { execution, describeExecution, problemWithChoice } from '../shared/execution'
import { BindingFields, ExecutionFields } from './Agents'
import { Button, IconButton, Select, AgentIcon, useStudio } from './ui'

type Save = (next: Settings) => Promise<void>
type Props<T> = {
  value: Settings
  save: Save
  draft?: T
  edit: (next?: T) => void
  configure: (agent: Agent) => void
  manageSource: (a: Agent, sandbox?: string) => void
}
const uuid = () => crypto.randomUUID()
function without<T extends { id: string }>(list: T[], id: string) {
  return list.filter(v => v.id !== id)
}

export function BotLibrary({
  value,
  save,
  draft: input,
  edit,
  configure,
  manageSource,
  manageRoles,
}: Props<Bot> & { manageRoles: () => void }) {
  const { confirm, newChat, toast } = useStudio()
  const [busy, wait] = useState(false)
  const list = value.bots
  const cards = personas(value)
  const card = cards.find(p => p.id === input?.roleId)
  const draft = input && card ? withPersona(input, card) : input
  const custom = list.filter(b => !isBuiltin(b))
  const exists = list.some(b => b.id === draft?.id) || (!!draft && isBuiltin(draft))
  function create(b?: Bot) {
    edit(
      b
        ? { ...b, id: uuid(), name: (b.name + ' 副本').slice(0, 90) }
        : {
            name: '',
            id: uuid(),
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
    const problem = problemWithChoice(value, b)
    if (problem) return toast(problem, true)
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
    const bound = resolvedBot(value, b)
    const a = bound.agent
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
            {b.agent ? b.profile || '自定义' : '跟随工作台'} · {describeExecution(value, bound)}
            {b.skill && <span>{b.skill}</span>}
          </div>
        </div>
        <IconButton
          title={'与 ' + b.name + ' 对话'}
          onClick={() => newChat({ ...execution(value, bound), bot: bound, root: '' })}
        >
          <MessageSquarePlus size={15} />
        </IconButton>
        <IconButton title={'复制 ' + b.name} onClick={() => create(b)}>
          <Copy size={15} />
        </IconButton>
        {fixed && list.some(c => c.id === b.id) && (
          <IconButton
            title={'还原 ' + b.name}
            onClick={async () => {
              if (
                await confirm({
                  title: '恢复内置 Bot 配置？',
                  body: '恢复原有角色关联并跟随工作台。已有节点和对话保持原样。',
                  ok: '还原 Bot',
                })
              )
                await save({ ...value, bots: without(list, b.id) })
            }}
          >
            <RotateCcw size={15} />
          </IconButton>
        )}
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
          <div className="field">
            <div className="row">
              <b className="grow">角色</b>
              <button type="button" className="text-action" onClick={manageRoles}>
                管理角色
              </button>
            </div>
            <Select
              aria-label="关联角色"
              value={draft.roleId || ''}
              onChange={e =>
                edit(
                  withPersona(
                    draft,
                    cards.find(p => p.id === e.target.value),
                  ),
                )
              }
            >
              <option value="">独立编写</option>
              {cards.map(p => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.role}
                </option>
              ))}
            </Select>
          </div>
        </div>
        {draft.roleId ? (
          <div className="bot-note">
            <BotIcon size={15} />
            <span>
              <b>{draft.role}</b>
              {draft.skill ? ' · ' + draft.skill : ''}
              <br />
              {draft.instructions || '未附加角色指令'}
            </span>
          </div>
        ) : (
          <>
            <label>
              职责
              <input
                aria-label="Bot 角色"
                maxLength={90}
                placeholder="例如 Java 代码审查员"
                value={draft.role}
                onChange={e => edit({ ...draft, role: e.target.value })}
              />
            </label>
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
          </>
        )}
        <hr />
        <BindingFields
          source={value}
          value={{ bot: draft }}
          update={v => edit(v.bot)}
          showBot={false}
          inherit={false}
          quick={false}
          configure={configure}
          manageSource={manageSource}
          modelLabel="Bot 模型"
        />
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
        Bot 把角色和执行器方案组合起来。可跟随工作台，也能单独选环境和模型。不同节点的对话相互独立。
      </p>
      {!!custom.length && (
        <div>
          <h4>我的 Bot</h4>
          {custom.map(b => item(b))}
        </div>
      )}
      <div>
        <h4>内置 Bot · 编辑后用于新节点</h4>
        {builtinDefinitions(value).map(b => item(b, true))}
      </div>
    </>
  )
}
export function Profiles({ value, save, draft, edit, configure, manageSource }: Props<Profile>) {
  const { confirm, toast, newChat } = useStudio()
  const [busy, wait] = useState(false)
  const list = value.profiles
  const linkedBots = (p: Profile) =>
    value.bots.filter(b => (b.profileId ? b.profileId === p.id : b.profile === p.name))
  const { agent, sandbox, sourceId, model } = execution(value, {})
  async function store() {
    if (!draft || busy) return
    const parsed = profileSchema.safeParse(draft)
    if (!parsed.success) return toast('请检查执行器名称和模型 ID。', true)
    const p = parsed.data
    const problem = problemWithChoice(value, p)
    if (problem) return toast(problem, true)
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
    const bots = value.bots.map(b => (linked.includes(b) ? { ...b, ...profileExecution(p) } : b))
    wait(true)
    try {
      await save({ ...value, bots, profiles: [p, ...without(list, p.id)] })
      edit(undefined)
    } finally {
      wait(false)
    }
  }
  async function remove(p: Profile) {
    if (value.defaultProfileId === p.id) return toast('请先在「通用」更换工作台默认方案。', true)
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
        <div className="binding">
          <ExecutionFields
            lib={value}
            current={draft}
            change={({ agent, sandbox, sourceId, model }) =>
              edit({ ...draft, agent, sandbox, sourceId, model })
            }
            agentLabel="方案 Agent"
            modelLabel="方案模型"
            configure={configure}
            manageSource={manageSource}
          />
        </div>
        <p className="hint">
          跟随 CLI 时使用当前环境的官方账号或已配置的第三方服务。指定来源后，可选择模型或输入准确的模型 ID。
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
          onClick={() => edit({ id: uuid(), name: '', agent, model, sandbox, sourceId })}
        >
          <CirclePlus size={15} />
          新建执行器
        </Button>
      </div>
      <p className="hint">保存常用的 Agent、运行环境、模型来源和模型。点击星标可将方案设为工作台默认值。</p>
      {!list.length && (
        <div className="decision">
          <Settings2 size={17} />
          <div>
            <b>还没有自定义方案</b>
            <p>例如为 Claude Code 保存“快速规划”和“深度审查”，分别使用 sonnet 和 opus。</p>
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
              <p className="ellipsis">{describeExecution(value, p)}</p>
              <div
                className="library-meta ellipsis"
                title={linkedBots(p)
                  .map(b => b.name)
                  .join('、')}
              >
                {value.defaultProfileId === p.id ? '工作台默认 · ' : ''}
                {linkedBots(p).length} 个 Bot 直接关联
              </div>
            </div>
            <IconButton
              title={value.defaultProfileId === p.id ? '工作台默认方案' : '将 ' + p.name + ' 设为工作台默认'}
              onClick={() => save({ ...value, defaultProfileId: p.id })}
            >
              <Star size={16} className={value.defaultProfileId === p.id ? 'starred' : ''} />
            </IconButton>
            <IconButton
              title={'使用 ' + p.name + ' 对话'}
              onClick={() => newChat({ root: '', ...execution(value, { ...p, profileId: p.id }) })}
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
