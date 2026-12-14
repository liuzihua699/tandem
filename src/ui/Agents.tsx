import { useId, useState } from 'react'
import { Bot as BotIcon, ChevronDown, RefreshCcw, SlidersHorizontal } from 'lucide-react'
import { agents, names } from '../shared/types'
import type { Agent, Bot, AgentConfig, Settings } from '../shared/types'
import { allBots, builtinBots, isBuiltin, profileName } from '../shared/bots'
import { sandboxTools } from '../shared/dingtalk'
import { catalog } from '../shared/catalog'
import { AgentIcon, api, useStudio, cn, IconButton, Select } from './ui'

export type Binding = { bot?: Bot; agent?: Agent; model?: string; sandbox?: string }
export function SandboxSelect({
  lib,
  agent,
  value,
  change,
}: {
  lib: Settings
  agent: Agent
  value?: string
  change: (v?: string) => void
}) {
  const boxes = lib.sandboxes.filter(b => b.agent === agent)
  const selected = boxes.find(b => b.id === value)
  const missing = value && !selected
  return (
    <label>
      运行环境
      <Select
        className="execution-select"
        aria-label="运行环境"
        value={value || ''}
        onChange={e => change(e.target.value || undefined)}
      >
        <option value="">
          常规 · {names[agent]} {lib.agents[agent].host === 'wsl' ? 'WSL' : '配置'}
        </option>
        {missing && <option value={value}>沙箱已不可用 · 请重新选择</option>}
        {boxes.map(b => (
          <option key={b.id} value={b.id}>
            独立沙箱 · {b.name}
          </option>
        ))}
      </Select>
      {selected && (
        <small>
          使用「{selected.name}」的 {selected.skills.length + (selected.localSkills?.length ?? 0)} 项技能和{' '}
          {sandboxTools(selected).length} 个托管 MCP{selected.dingTalk ? '（含钉钉只读）' : ''}
          ，忽略节点及角色的附加技能。
        </small>
      )}
      {missing && <small className="red">此沙箱不可用。请选择其他环境，当前任务不会改用个人配置。</small>}
      {!boxes.length && !missing && <small>在「设置 → Agent 沙箱」创建独立环境</small>}
    </label>
  )
}
export function ModelField({
  agent,
  value,
  change,
  label = '模型 ID',
  cfg,
  placeholder,
  disabled = false,
  lookup = false,
  sandbox,
}: {
  agent: Agent
  value: string
  change: (v: string) => void
  label?: string
  cfg?: AgentConfig
  placeholder?: string
  disabled?: boolean
  lookup?: boolean
  sandbox?: string
}) {
  const { settings, toast } = useStudio()
  const config = cfg || settings.agents[agent]
  const [found, set] = useState<{ agent: Agent; ids: string[] }>()
  const [busy, wait] = useState(false)
  const list = useId()
  const models = [
    ...new Set(
      [
        ...(found?.agent === agent ? found.ids : []),
        !sandbox ? config.model : '',
        ...settings.profiles.filter(p => p.agent === agent && p.sandbox === sandbox).map(p => p.model),
        ...catalog[agent].models,
      ].filter(Boolean),
    ),
  ]
  async function load() {
    wait(true)
    try {
      const ids = await api<string[]>(
        sandbox ? { cmd: 'sandbox', id: sandbox, op: 'models' } : { cmd: 'models', agent, value: config },
      )
      set({ agent, ids })
      toast(
        ids.length
          ? '读取到 ' + ids.length + ' 个模型，可从下拉菜单选择。'
          : 'CLI 没有列出模型，可输入准确的模型 ID。',
      )
    } finally {
      wait(false)
    }
  }
  return (
    <div className="row model-control">
      <input
        aria-label={label}
        title={value || placeholder || '使用 CLI 默认模型'}
        maxLength={140}
        value={value}
        placeholder={placeholder || (agent === 'dsh' ? '提供方/模型 ID 或留空' : '跟随 CLI 默认模型')}
        onChange={e => change(e.target.value)}
        list={list}
        disabled={disabled}
      />
      <datalist id={list}>
        {models.map(m => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <div className="model-menu" title="选择模型">
        <ChevronDown size={14} />
        <select
          disabled={disabled}
          value={value}
          aria-label={label + '列表'}
          onChange={e => change(e.target.value)}
        >
          <option value="">使用默认模型</option>
          {value && !models.includes(value) && <option value={value}>{value}</option>}
          {models.map(m => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>
      {lookup && catalog[agent].list && (
        <IconButton disabled={busy || disabled} title="从 CLI 读取模型列表" onClick={load}>
          <RefreshCcw size={14} className={cn(busy && 'spin')} />
        </IconButton>
      )}
    </div>
  )
}
const locations = { native: '本机', wsl: 'WSL', missing: '未检测到', separate: '独立安装' }

export function AgentSelect({
  value,
  change,
  inherit = false,
  independent = false,
  label = '执行器',
  disabled = false,
}: {
  value?: Agent
  change: (a?: Agent) => void
  inherit?: boolean | string
  independent?: boolean
  label?: string
  disabled?: boolean
}) {
  const { probes, settings } = useStudio()
  const inherited = typeof inherit === 'string' ? inherit : '使用新建默认值 · ' + names[settings.defaultAgent]
  const locationOf = (a: Agent) => {
    const probe = probes[a]
    return independent ? 'separate' : probe?.ok ? probe.host : probe ? 'missing' : undefined
  }
  function entry(a: Agent) {
    const location = locationOf(a)
    return (
      <span className="agent-entry">
        <span className={'agent-symbol symbol-' + a} aria-hidden="true">
          <AgentIcon agent={a} />
        </span>
        <span className="grow ellipsis">{names[a]}</span>
        {location && <span className={'agent-location loc-' + location}>{locations[location]}</span>}
      </span>
    )
  }
  return (
    <Select
      className="execution-select agent-select"
      value={value || ''}
      disabled={disabled}
      aria-label={label}
      title={value ? names[value] : inherited}
      onChange={e => change((e.target.value || undefined) as Agent | undefined)}
    >
      {/* Show live probe changes even if the selected Agent itself hasn't changed. */}
      <button type="button">{value ? entry(value) : inherited}</button>
      {inherit && <option value="">{inherited}</option>}
      {agents.map(a => {
        const location = locationOf(a)
        return (
          <option key={a} value={a} aria-label={location ? names[a] + ' · ' + locations[location] : names[a]}>
            {entry(a)}
          </option>
        )
      })}
    </Select>
  )
}
export function BotSelect({
  bot,
  change,
  brief = false,
  empty = '按节点职责自动选择',
  label = '选择 Bot',
  disabled = false,
  source,
}: {
  bot?: Bot
  change: (b?: Bot) => void
  brief?: boolean
  empty?: string
  label?: string
  disabled?: boolean
  source?: Settings
}) {
  const { settings } = useStudio()
  const library = source || settings
  const list = allBots(library)
  const existing = list.find(b => b.id === bot?.id)
  const outdated =
    bot &&
    (!existing ||
      ['name', 'role', 'instructions', 'skill', 'agent', 'model', 'profile', 'sandbox', 'profileId'].some(
        k => existing[k as keyof Bot] !== bot[k as keyof Bot],
      ))
  const item = (b: Bot) => (
    <option key={b.id} value={b.id}>
      <span className="bot-entry">
        <span>
          <b>{b.name}</b> · {b.role}
        </span>
        {b.agent && !brief && (
          <span className="bot-executor">
            <span className="bot-divider"> / </span>
            {names[b.agent]} · {b.model || 'CLI 默认'}
            {b.sandbox ? ' · 沙箱' : ''}
          </span>
        )}
      </span>
    </option>
  )
  return (
    <Select
      className="execution-select bot-select"
      aria-label={label}
      disabled={disabled}
      value={outdated ? 'snapshot' : bot?.id || ''}
      title={bot ? bot.name + ' · ' + bot.role : empty}
      onChange={e => change(e.target.value === 'snapshot' ? bot : list.find(b => b.id === e.target.value))}
    >
      <option value="">{empty}</option>
      {outdated && <option value="snapshot">{bot?.name} · 当前版本</option>}
      {list.some(b => !isBuiltin(b)) && (
        <optgroup label="我的 Bot">{list.filter(b => !isBuiltin(b)).map(item)}</optgroup>
      )}
      <optgroup label="内置角色">{builtinBots(library).map(item)}</optgroup>
    </Select>
  )
}

export function BindingFields({
  value,
  update,
  defaultBot,
  emptyBot,
  inherit = true,
  showBot = true,
  source,
  modelLabel = '本节点模型 ID',
  compact = false,
  quick = true,
  configure,
}: {
  value: Binding
  update: (b: Binding) => void
  defaultBot?: Bot
  emptyBot?: string
  inherit?: boolean
  showBot?: boolean
  source?: Settings
  modelLabel?: string
  compact?: boolean
  quick?: boolean
  configure?: (agent: Agent) => void
}) {
  const { open, settings, probes } = useStudio()
  const lib = source || settings
  const primary = defaultBot ? builtinBots(lib).find(b => b.id === defaultBot.id) : undefined
  const bot = value.bot
  const implicit = !bot && !value.agent ? primary : undefined
  const active = bot?.agent ?? value.agent ?? implicit?.agent ?? lib.defaultAgent
  const box = bot?.sandbox ?? value.sandbox ?? implicit?.sandbox
  const current = bot?.model ?? value.model ?? implicit?.model ?? (box ? '' : lib.agents[active].model)
  const [profile, choose] = useState('')
  const selected = lib.profiles.find(
    p =>
      (bot?.profileId ? p.id === bot.profileId : p.name === (bot?.profile || profile)) &&
      p.agent === active &&
      p.model === current &&
      p.sandbox === box,
  )
  function bind(a: Agent, model?: string, name?: string, sandbox?: string, profileId?: string) {
    choose(name || '')
    const b = bot ?? primary
    update({
      bot: b ? { ...b, agent: a, model, profile: name, profileId, sandbox } : undefined,
      agent: a,
      model,
      sandbox,
    })
  }
  function pick(b?: Bot) {
    choose('')
    update({
      bot: b,
      agent: b?.agent ?? (inherit ? undefined : lib.defaultAgent),
      model: b?.model,
      sandbox: b?.sandbox,
    })
  }
  return (
    <div className={cn('binding', compact && 'compact')}>
      {showBot && (
        <div className="field">
          <div className="row">
            <b className="grow">执行 Bot</b>
            {quick && (
              <button className="text-action" onClick={() => open({ name: 'settings', tab: 'bots' })}>
                管理 Bot
              </button>
            )}
          </div>
          <BotSelect
            source={lib}
            bot={bot}
            change={pick}
            empty={
              emptyBot ||
              (defaultBot ? '默认 · ' + defaultBot.name + ' / ' + defaultBot.role : '直接使用 Agent')
            }
          />
          {bot && !compact && (
            <div className="bot-note">
              <BotIcon size={15} />
              <span>{bot.instructions || bot.role}</span>
            </div>
          )}
        </div>
      )}
      {!!lib.profiles.length && (
        <label>
          执行器方案
          <Select
            className="execution-select"
            aria-label="执行器方案"
            value={selected?.id || ''}
            onChange={e => {
              const p = lib.profiles.find(p => p.id === e.target.value)
              if (p) bind(p.agent, p.model, p.name, p.sandbox, p.id)
              else bind(active, current, undefined, box)
            }}
          >
            <option value="">自定义 Agent 与模型</option>
            {lib.profiles.map(p => (
              <option key={p.id} value={p.id}>
                {profileName(p)}
              </option>
            ))}
          </Select>
        </label>
      )}
      <div className="field-grid">
        <label>
          Agent
          <AgentSelect value={active} change={a => bind(a!, lib.agents[a!].model)} />
        </label>
        <div className="field">
          <b>模型</b>
          <ModelField
            key={active + (box ?? '')}
            sandbox={box}
            cfg={lib.agents[active]}
            label={modelLabel}
            agent={active}
            value={current}
            change={m => bind(active, m, undefined, box)}
            lookup
          />
        </div>
      </div>
      <SandboxSelect
        lib={lib}
        agent={active}
        value={box}
        change={id => bind(active, id ? '' : lib.agents[active].model, undefined, id)}
      />
      {!box && probes[active] && !probes[active]?.ok && (
        <div className="row hint">
          <span className="grow">未检测到 {names[active]}</span>
          {(quick || configure) && (
            <button
              className="text-action"
              onClick={() =>
                configure ? configure(active) : open({ name: 'settings', tab: 'agents', agent: active })
              }
            >
              <SlidersHorizontal size={13} />
              下载与配置
            </button>
          )}
        </div>
      )}
    </div>
  )
}
