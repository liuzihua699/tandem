import { useId, useState } from 'react'
import { Bot as BotIcon, ChevronDown, RefreshCcw, SlidersHorizontal } from 'lucide-react'
import { agents, names } from '../shared/types'
import type { Agent, Bot, AgentConfig, Settings } from '../shared/types'
import { allBots, botList, profileName } from '../shared/bots'
import { catalog } from '../shared/catalog'
import { api, useStudio, cn, IconButton, Select } from './ui'

export type Binding = { bot?: Bot; agent?: Agent; model?: string }
export function ModelField({
  agent,
  value,
  change,
  label = '模型 ID',
  cfg,
  placeholder,
  disabled = false,
  lookup = false,
}: {
  agent: Agent
  value: string
  change: (v: string) => void
  label?: string
  cfg?: AgentConfig
  placeholder?: string
  disabled?: boolean
  lookup?: boolean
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
        config.model,
        ...settings.profiles.filter(p => p.agent === agent).map(p => p.model),
        ...catalog[agent].models,
      ].filter(Boolean),
    ),
  ]
  async function load() {
    wait(true)
    try {
      const ids = await api<string[]>({ cmd: 'models', agent, value: config })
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
        title={value || config.model || '使用 CLI 默认模型'}
        maxLength={140}
        value={value}
        placeholder={
          config.model || placeholder || (agent === 'dsh' ? '提供方/模型 ID 或留空' : '跟随 CLI 默认模型')
        }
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
          value={models.includes(value) ? value : ''}
          aria-label={label + '列表'}
          onChange={e => change(e.target.value)}
        >
          <option value="">使用默认模型</option>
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
export function AgentSelect({
  value,
  change,
  inherit = false,
  label = '执行器',
  disabled = false,
}: {
  value?: Agent
  change: (a?: Agent) => void
  inherit?: boolean
  label?: string
  disabled?: boolean
}) {
  const { probes, flow } = useStudio()
  return (
    <Select
      value={value || ''}
      disabled={disabled}
      aria-label={label}
      onChange={e => change((e.target.value || undefined) as Agent | undefined)}
    >
      {inherit && <option value="">跟随需求 · {names[flow.agent]}</option>}
      {agents.map(a => (
        <option value={a} key={a}>
          {names[a]}
          {probes[a]?.ok
            ? probes[a]?.host === 'wsl'
              ? ' · WSL'
              : ' · 本机'
            : probes[a]
              ? ' · 未检测到'
              : ''}
        </option>
      ))}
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
      ['name', 'role', 'instructions', 'skill', 'agent', 'model', 'profile'].some(
        k => existing[k as keyof Bot] !== bot[k as keyof Bot],
      ))
  const item = (b: Bot) => (
    <option key={b.id} value={b.id}>
      {b.name} · {b.role}
      {b.agent && !brief ? ' / ' + names[b.agent] : ''}
    </option>
  )
  return (
    <Select
      aria-label={label}
      disabled={disabled}
      value={outdated ? 'snapshot' : bot?.id || ''}
      title={bot ? bot.name + ' · ' + bot.role : empty}
      onChange={e => change(e.target.value === 'snapshot' ? bot : list.find(b => b.id === e.target.value))}
    >
      <option value="">{empty}</option>
      {outdated && <option value="snapshot">{bot?.name} · 当前版本</option>}
      {!!library.bots.length && <optgroup label="我的 Bot">{library.bots.map(item)}</optgroup>}
      <optgroup label="内置角色">{botList.map(item)}</optgroup>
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
  const { flow, open, settings, probes } = useStudio()
  const lib = source || settings
  const { bot } = value
  const agent = bot?.agent ?? value.agent
  const active = agent ?? (inherit ? flow.agent : lib.defaultAgent)
  const current = bot?.model ?? value.model ?? ''
  const [profile, choose] = useState('')
  const selected = lib.profiles.find(
    p => p.name === (bot?.profile || profile) && p.agent === agent && p.model === current,
  )
  function bind(a?: Agent, model?: string, name?: string) {
    choose(name || '')
    update({
      bot: bot ? { ...bot, agent: a, model: model || undefined, profile: name } : undefined,
      agent: a,
      model: model || undefined,
    })
  }
  function pick(b?: Bot) {
    choose('')
    update({ bot: b, agent: b?.agent ?? (inherit ? undefined : lib.defaultAgent), model: b?.model })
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
            aria-label="执行器方案"
            value={selected?.id || ''}
            onChange={e => {
              const p = lib.profiles.find(p => p.id === e.target.value)
              if (p) bind(p.agent, p.model, p.name)
              else bind(inherit ? undefined : lib.defaultAgent)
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
          <AgentSelect value={agent} change={a => bind(a)} inherit={inherit} />
        </label>
        <div className="field">
          <b>模型</b>
          <ModelField
            key={active}
            cfg={lib.agents[active]}
            label={modelLabel}
            agent={active}
            value={current}
            change={m => bind(agent ?? active, m)}
            lookup
          />
        </div>
      </div>
      {probes[active] && !probes[active]?.ok && (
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
