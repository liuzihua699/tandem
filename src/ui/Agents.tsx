import { useState } from 'react'
import { Bot as BotIcon, Box, ChevronDown, RefreshCcw, SlidersHorizontal } from 'lucide-react'
import { agents, names } from '../shared/types'
import type { Agent, Bot, ModelSource, AgentConfig, Settings } from '../shared/types'
import { allBots, isBuiltin, type Choice, roleBot, defaultExecution, profileExecution } from '../shared/bots'
import {
  describeExecution,
  execution,
  selectExecution,
  problemWithChoice,
  sameExecution,
  updateBinding,
  type Execution,
} from '../shared/execution'
import { modeNames } from '../shared/sources'
import { sandboxTools } from '../shared/mcp'
import { catalog } from '../shared/catalog'
import { AgentIcon, api, useStudio, cn, IconButton, Select } from './ui'

export type Binding = Choice
export function SandboxSelect({
  lib,
  agent,
  label = '运行环境',
  disabled,
  value,
  change,
}: {
  lib: Settings
  agent: Agent
  label?: string
  disabled?: boolean
  value?: string
  change: (v?: string) => void
}) {
  const boxes = lib.sandboxes
  const selected = boxes.find(b => b.id === value)
  const missing = value && !selected
  return (
    <label>
      运行环境
      <Select
        className="execution-select"
        aria-label={label}
        disabled={disabled}
        value={value || ''}
        onChange={e => change(e.target.value || undefined)}
      >
        <button type="button">
          <span className="picked-summary">
            {selected
              ? selected.name + ' · ' + names[selected.agent] + ' 沙箱'
              : missing
                ? '沙箱不可用'
                : '常规 · ' + names[agent] + (lib.agents[agent].host === 'wsl' ? ' WSL' : ' 配置')}
          </span>
        </button>
        <option value="">
          常规 · {names[agent]} {lib.agents[agent].host === 'wsl' ? 'WSL' : '配置'}
        </option>
        {missing && <option value={value}>沙箱已不可用 · 请重新选择</option>}
        {boxes.map(b => (
          <option key={b.id} value={b.id}>
            {b.name} · {names[b.agent]} 沙箱
          </option>
        ))}
      </Select>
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
  source,
  lib,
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
  source?: ModelSource
  lib?: Settings
}) {
  const { settings, toast } = useStudio()
  const config = cfg || settings.agents[agent]
  const [found, set] = useState<{ agent: Agent; ids: string[] }>()
  const [busy, wait] = useState(false)
  const models = source
    ? source.models
    : [
        ...new Set(
          [
            ...(found?.agent === agent ? found.ids : []),
            !sandbox ? config.model : '',
            ...(lib ?? settings).profiles
              .filter(p => p.agent === agent && p.sandbox === sandbox && !p.sourceId)
              .map(p => p.model),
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
        placeholder={
          source
            ? '请选择或输入模型 ID'
            : placeholder || (agent === 'dsh' ? '提供方/模型 ID 或留空' : '跟随 CLI 默认模型')
        }
        onChange={e => change(e.target.value)}
        autoComplete="off"
        onKeyDown={e => {
          if (e.key !== 'ArrowDown') return
          e.preventDefault()
          e.currentTarget.parentElement?.querySelector('select')?.showPicker()
        }}
        disabled={disabled}
      />
      <div className="model-menu" title="选择模型">
        <ChevronDown size={14} />
        <select
          disabled={disabled}
          value={value}
          aria-label={label + '列表'}
          onChange={e => change(e.target.value)}
        >
          {!source && <option value="">使用默认模型</option>}
          {source && !value && (
            <option disabled value="">
              选择模型
            </option>
          )}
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
    return independent && value === a ? 'separate' : probe?.ok ? probe.host : probe ? 'missing' : undefined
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
  exclude,
  bot,
  change,
  brief = false,
  empty = '按节点职责自动选择',
  label = '选择 Bot',
  disabled = false,
  source,
}: {
  bot?: Bot
  exclude?: string
  change: (b?: Bot) => void
  brief?: boolean
  empty?: string
  label?: string
  disabled?: boolean
  source?: Settings
}) {
  const { settings } = useStudio()
  const library = source || settings
  const list = allBots(library).filter(b => b.id !== exclude)
  const existing = list.find(b => b.id === bot?.id)
  const outdated =
    bot &&
    (!existing ||
      [
        'name',
        'role',
        'instructions',
        'skill',
        'agent',
        'model',
        'profile',
        'sandbox',
        'profileId',
        'sourceId',
        'roleId',
      ].some(k => existing[k as keyof Bot] !== bot[k as keyof Bot]))
  const item = (b: Bot) => (
    <option key={b.id} value={b.id}>
      <span className="bot-entry">
        <span>
          <b>{b.name}</b> · {b.role}
        </span>
        {b.agent && !brief && (
          <span className="bot-executor">
            <span className="bot-divider"> / </span>
            {describeExecution(library, b)}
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
      <button type="button">
        <span className="picked-summary">{bot ? bot.name + ' · ' + bot.role : empty}</span>
      </button>
      <option value="">{empty}</option>
      {outdated && <option value="snapshot">{bot?.name} · 当前版本</option>}
      {list.some(b => !isBuiltin(b)) && (
        <optgroup label="我的 Bot">{list.filter(b => !isBuiltin(b)).map(item)}</optgroup>
      )}
      <optgroup label="内置 Bot">{list.filter(isBuiltin).map(item)}</optgroup>
    </Select>
  )
}

export function ExecutionFields({
  lib,
  current,
  change,
  agentLabel = '执行器',
  prefix = '',
  modelLabel = '模型 ID',
  configure,
  manageSource,
}: {
  lib: Settings
  current: Execution
  change: (v: Execution) => void
  agentLabel?: string
  modelLabel?: string
  prefix?: string
  configure?: (agent: Agent) => void
  manageSource?: (agent: Agent, sandbox?: string) => void
}) {
  const { probes } = useStudio()
  const { agent, sandbox, sourceId, model } = current
  const box = lib.sandboxes.find(b => b.id === sandbox && b.agent === agent)
  const available = lib.sources.filter(s => s.agent === agent && s.sandbox === sandbox)
  const source = available.find(s => s.id === sourceId)
  const error = problemWithChoice(lib, current)
  const select = (edit: Parameters<typeof selectExecution>[2]) => change(selectExecution(lib, current, edit))
  return (
    <>
      <div className="field-grid">
        <label>
          Agent
          <AgentSelect
            label={agentLabel}
            independent={!!sandbox}
            value={agent}
            change={a => select({ agent: a! })}
          />
        </label>
        <SandboxSelect
          lib={lib}
          agent={agent}
          label={prefix + '运行环境'}
          value={sandbox}
          change={id => select({ sandbox: id })}
        />
      </div>
      <div className="field-grid">
        <div className="field">
          <div className="row">
            <b className="grow">模型来源</b>
            {manageSource && (
              <button type="button" className="text-action" onClick={() => manageSource(agent, sandbox)}>
                {available.length ? '管理来源' : '添加来源'}
              </button>
            )}
          </div>
          <Select
            className="execution-select"
            aria-label={prefix + '模型来源'}
            value={sourceId || ''}
            onChange={e => select({ sourceId: e.target.value || undefined })}
          >
            <button type="button">
              <span className="picked-summary">
                {source?.name ?? (sourceId ? '来源已不可用' : '跟随 CLI 配置')}
              </span>
            </button>
            <option value="">跟随 CLI 配置</option>
            {sourceId && !source && (
              <option value={sourceId} disabled>
                来源已不可用
              </option>
            )}
            {available.map(s => (
              <option key={s.id} value={s.id}>
                {s.name} · {modeNames[s.mode]}
              </option>
            ))}
          </Select>
        </div>
        <div className="field">
          <b>模型</b>
          <ModelField
            key={[agent, sandbox, sourceId].join('/')}
            sandbox={sandbox}
            source={source}
            cfg={lib.agents[agent]}
            lib={lib}
            label={modelLabel}
            agent={agent}
            value={model}
            change={m => select({ model: m })}
            lookup={!sourceId}
            disabled={!!sourceId && !source}
          />
        </div>
      </div>
      {error && (
        <small className="red" role="alert">
          {error}
        </small>
      )}
      {box && (
        <div className="selection-tip">
          <Box size={13} />
          {box.name} · {box.skills.length + (box.localSkills?.length ?? 0)} 项技能 ·{' '}
          {sandboxTools(box).length} 个托管 MCP · 仅加载沙箱技能
        </div>
      )}
      {!sandbox && probes[agent] && !probes[agent]?.ok && configure && (
        <div className="row hint">
          <span className="grow">未检测到 {names[agent]}</span>
          <button type="button" className="text-action" onClick={() => configure(agent)}>
            <SlidersHorizontal size={13} /> 下载与配置
          </button>
        </div>
      )}
    </>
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
  manageSource,
  prefix = '',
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
  manageSource?: (agent: Agent, sandbox?: string) => void
  prefix?: string
}) {
  const { open, settings } = useStudio()
  const lib = source || settings
  const primary = defaultBot ? roleBot(lib, defaultBot) : undefined
  const bot = value.bot
  const active = execution(lib, !bot && !value.agent && primary ? { bot: primary } : value)
  const following = !bot?.agent && !value.agent
  const selected = lib.profiles.find(
    p => p.id === active.profileId && sameExecution(active, profileExecution(p)),
  )
  const original = showBot && bot ? allBots(lib).find(b => b.id === bot.id) : undefined
  const saved = original ? execution(lib, original) : undefined
  const followLabel =
    showBot && inherit && !bot
      ? primary
        ? '按节点职责'
        : '按任务分配'
      : showBot && bot
        ? '填入工作台默认值'
        : '跟随工作台'
  const bind = (next?: Execution) => update(updateBinding(bot ?? primary, next))
  const selectDefault = () => {
    if (!showBot) bind()
    else if (!bot) update({})
    else bind(defaultExecution(lib))
  }
  return (
    <div className={cn('binding', compact && 'compact')}>
      <div className={cn(showBot && 'field-grid')}>
        {showBot && (
          <div className="field">
            <div className="row">
              <b className="grow">执行 Bot</b>
              {quick && (
                <button
                  type="button"
                  className="text-action"
                  onClick={() => open({ name: 'settings', tab: 'bots' })}
                >
                  管理 Bot
                </button>
              )}
            </div>
            <BotSelect
              source={lib}
              label={prefix ? prefix + ' Bot' : '选择 Bot'}
              bot={bot}
              change={b => update(b ? updateBinding(b, execution(lib, { bot: b })) : {})}
              empty={
                emptyBot || (primary ? '默认 · ' + primary.name + ' / ' + primary.role : '直接使用 Agent')
              }
            />
          </div>
        )}
        <label>
          执行器方案
          <Select
            className="execution-select"
            aria-label={prefix + '执行器方案'}
            value={following ? '$follow' : selected?.id || ''}
            onChange={e => {
              const id = e.target.value
              if (id === '$follow') return selectDefault()
              const p = lib.profiles.find(v => v.id === id)
              bind(p ? profileExecution(p) : { ...active, profile: undefined, profileId: undefined })
            }}
          >
            <button type="button">
              <span className="picked-summary">
                {following ? followLabel : selected?.name || '自定义配置'}
              </span>
            </button>
            <option value="$follow">{followLabel}</option>
            {lib.profiles.map(p => (
              <option key={p.id} value={p.id}>
                {p.name} · {describeExecution(lib, p)}
              </option>
            ))}
            <option value="">自定义配置</option>
          </Select>
        </label>
      </div>
      {bot && !compact && showBot && (
        <div className="bot-note">
          <BotIcon size={15} />
          <span>{bot.instructions || bot.role}</span>
        </div>
      )}
      <ExecutionFields
        lib={lib}
        current={active}
        change={bind}
        agentLabel={prefix + '执行器'}
        prefix={prefix}
        modelLabel={modelLabel}
        configure={
          configure ?? (quick ? agent => open({ name: 'settings', tab: 'agents', agent }) : undefined)
        }
        manageSource={
          manageSource ??
          (quick
            ? (agent, sandbox) =>
                open({
                  name: 'settings',
                  tab: 'sources',
                  agent,
                  sandbox,
                  pickSource: s =>
                    bind({ agent: s.agent, sandbox: s.sandbox, model: s.models[0], sourceId: s.id }),
                })
            : undefined)
        }
      />
      {saved && !sameExecution(active, saved) && (
        <div className="row binding-override">
          <small className="grow">仅在这里使用，Bot 和方案保持原配置。</small>
          <button
            type="button"
            className="text-action"
            title={'恢复执行方式 · ' + describeExecution(lib, saved)}
            onClick={() => bind(saved)}
          >
            恢复 Bot 配置
          </button>
        </div>
      )}
      {!showBot && (
        <p className="hint">
          {following
            ? '随工作台默认设置更新。'
            : selected
              ? '随「' + selected.name + '」更新。'
              : '此 Bot 使用独立配置。'}{' '}
          单独更改任一项将切换为自定义配置。
        </p>
      )}
    </div>
  )
}
