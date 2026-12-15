import { useState } from 'react'
import {
  ArrowLeft,
  CirclePlus,
  ExternalLink,
  KeyRound,
  Link2,
  ListFilter,
  Pencil,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { modelSourceSchema, names, type Agent, type ModelSource, type Settings } from '../shared/types'
import { adapters, modeNames, canDiscover, type CatalogEntry } from '../shared/sources'
import { execution } from '../shared/execution'
import { AgentSelect, SandboxSelect } from './Agents'
import { AgentIcon, api, Button, IconButton, Select, useStudio } from './ui'

export type SourcePicker = { agent: Agent; sandbox?: string; pick?: (source: ModelSource) => void }
type Props = {
  value: Settings
  save: (next: Settings, key?: { id: string; secret: string }) => Promise<void>
  initial?: SourcePicker
}
function create(agent: Agent, sandbox?: string): ModelSource {
  return {
    name: '',
    id: crypto.randomUUID(),
    agent,
    sandbox,
    target: '',
    mode: adapters[agent].modes[0],
    models: [],
  }
}
export function Sources({ value, save, initial }: Props) {
  const { confirm, probes, toast } = useStudio()
  const [draft, edit] = useState<ModelSource | undefined>(() =>
    initial && !value.sources.some(s => s.agent === initial.agent && s.sandbox === initial.sandbox)
      ? create(initial.agent, initial.sandbox)
      : undefined,
  )
  const [busy, wait] = useState(false)
  const [secret, setSecret] = useState('')
  const [entries, found] = useState<CatalogEntry[]>()
  const [issue, fail] = useState('')
  const existing = !!draft && value.sources.some(s => s.id === draft.id)
  const linked = (src: ModelSource) => [...value.profiles, ...value.bots].filter(b => b.sourceId === src.id)
  const matches = (src: ModelSource) =>
    !!initial?.pick && src.agent === initial.agent && src.sandbox === initial.sandbox
  const envName = (src: ModelSource) =>
    src.sandbox ? value.sandboxes.find(s => s.id === src.sandbox)?.name || '不可用' : '常规'
  const start = (next?: ModelSource) => {
    setSecret('')
    fail('')
    found(undefined)
    edit(next)
  }
  async function discover() {
    if (!draft) return
    wait(true)
    fail('')
    try {
      found(await api<CatalogEntry[]>({ cmd: 'modelCatalog', agent: draft.agent, sandbox: draft.sandbox }))
    } catch (err) {
      fail((err as Error).message)
    } finally {
      wait(false)
    }
  }
  async function store() {
    if (!draft || busy) return
    const parsed = modelSourceSchema.safeParse({
      ...draft,
      models: [...new Set(draft.models.map(m => m.trim()).filter(Boolean))],
    })
    if (!parsed.success) {
      const e = parsed.error.issues[0]
      return fail(
        e.path[0] === 'name'
          ? '请填写来源名称。'
          : e.path[0] === 'models'
            ? '请填写有效的模型 ID，每行一个。'
            : e.path[0] === 'target' && !draft.target
              ? '请填写提供方、配置档或网关地址。'
              : e.message,
      )
    }
    const row = parsed.data
    if (value.sources.some(s => s.id !== row.id && s.name.toLowerCase() === row.name.toLowerCase()))
      return fail('这个来源名称已使用。')
    const key = row.mode === 'gateway' ? secret.trim() : ''
    if (row.mode === 'gateway' && !existing && !key) return fail('请输入网关 API Key。')
    if (key && !/^[\x21-\x7e]{8,4096}$/.test(key)) return fail('密钥需为 8 至 4096 个非空白字符。')
    if (key && [row.name, row.target, ...row.models].some(t => t.includes(key)))
      return fail('请从名称、地址或模型 ID 中移除密钥。')
    wait(true)
    fail('')
    try {
      await save(
        { ...value, sources: [row, ...value.sources.filter(s => s.id !== row.id)] },
        key ? { id: row.id, secret: key } : undefined,
      )
      start()
      if (matches(row)) initial?.pick?.(row)
    } catch (err) {
      fail((err as Error).message)
    } finally {
      wait(false)
    }
  }
  async function remove(src: ModelSource) {
    const used = linked(src)
    if (used.length) return toast('请先更换以下方案或 Bot 的来源　' + used.map(i => i.name).join('、'), true)
    if (
      !(await confirm({
        title: '移除「' + src.name + '」？',
        body:
          '引用该来源的节点和对话需要重新选择来源才能运行。' +
          (src.mode === 'gateway' ? '本机保存的网关密钥也将删除。' : 'CLI 原配置保持不变。'),
        ok: '移除来源',
        danger: true,
      }))
    )
      return
    await save({ ...value, sources: value.sources.filter(s => s.id !== src.id) })
  }
  if (draft) {
    const { agent, sandbox, mode } = draft
    const adapter = adapters[agent]
    const gateway = mode === 'gateway'
    const responses = gateway && agent === 'codex'
    const wsl =
      !sandbox &&
      (value.agents[agent].host === 'wsl' ||
        (value.agents[agent].host === 'auto' && probes[agent]?.host === 'wsl'))
    function scope(a: Agent, id?: string) {
      start({ ...create(a, id), name: draft!.name, id: draft!.id })
    }
    return (
      <>
        <div className="row">
          <IconButton title="返回模型来源" disabled={busy} onClick={() => start()}>
            <ArrowLeft size={16} />
          </IconButton>
          <h2 className="grow">{existing ? '编辑模型来源' : '添加模型来源'}</h2>
          <Button className="primary" onClick={store} disabled={busy}>
            {matches(draft) ? '保存并使用' : '保存来源'}
          </Button>
        </div>
        <label>
          来源名称
          <input
            autoFocus
            aria-label="来源名称"
            maxLength={90}
            placeholder="例如 团队网关、个人账号"
            value={draft.name}
            onChange={e => edit({ ...draft, name: e.target.value })}
          />
        </label>
        {existing ? (
          <div className="installer-box">
            <b>
              {names[agent]} · {envName(draft)} · {modeNames[mode]}
            </b>
            <span className="source-target">{draft.target}</span>
            <small>更换环境、提供方或地址时，请新建来源。</small>
          </div>
        ) : (
          <>
            <div className="field-grid">
              <label>
                Agent
                <AgentSelect
                  label="来源 Agent"
                  value={agent}
                  change={a => scope(a!)}
                  independent={!!sandbox}
                  disabled={busy}
                />
              </label>
              <SandboxSelect
                lib={value}
                label="来源环境"
                agent={agent}
                value={sandbox}
                disabled={busy}
                change={id => scope(value.sandboxes.find(b => b.id === id)?.agent ?? agent, id)}
              />
            </div>
            <div className="installer-box">
              <div className="row">
                <b className="grow">{modeNames[mode]}</b>
                <button className="text-action" onClick={() => api({ cmd: 'sourceGuide', agent })}>
                  配置说明 <ExternalLink size={12} />
                </button>
              </div>
              <p className="hint">
                {responses
                  ? '填写支持 OpenAI Responses API 的服务地址和专用密钥。仅为这次调用生成提供方，不写入 config.toml。'
                  : adapter.hint}
              </p>
              {canDiscover(agent) && !wsl && !gateway && (
                <>
                  <div>
                    <Button className="small" disabled={busy} onClick={discover}>
                      <ListFilter size={14} />
                      从当前环境读取
                    </Button>
                  </div>
                  {entries &&
                    (entries.length ? (
                      <Select
                        aria-label="发现的配置"
                        value=""
                        onChange={e => {
                          if (!e.target.value) return
                          const selected = entries[Number(e.target.value)]
                          edit({ ...draft, ...selected, name: draft.name || selected.target })
                          fail('')
                        }}
                      >
                        <option value="">已发现 {entries.length} 项配置，选择以填入</option>
                        {entries.map((entry, i) => (
                          <option key={entry.mode + entry.target} value={i}>
                            {entry.target} · {modeNames[entry.mode]} · {entry.models.length} 个模型
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <small>没有发现可用配置，可手动填写。</small>
                    ))}
                </>
              )}
              {wsl && !gateway && <small>请填写 WSL 内已经配置的名称。</small>}
            </div>
            {adapter.modes.length > 1 && (
              <label>
                使用方式
                <Select
                  aria-label="来源方式"
                  value={mode}
                  disabled={busy}
                  onChange={e =>
                    start({ ...draft, mode: e.target.value as ModelSource['mode'], target: '', models: [] })
                  }
                >
                  {adapter.modes.map(m => (
                    <option key={m} value={m}>
                      {modeNames[m]}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            <label>
              {mode === 'profile' ? '配置档名称' : responses ? 'Responses 兼容地址' : adapter.label}
              <input
                aria-label="来源目标"
                maxLength={512}
                spellCheck={false}
                autoComplete="off"
                value={draft.target}
                placeholder={
                  mode === 'profile'
                    ? '例如 work，对应 work.config.toml'
                    : responses
                      ? 'https://gateway.example.com/v1'
                      : adapter.example
                }
                onChange={e => edit({ ...draft, target: e.target.value })}
              />
            </label>
          </>
        )}
        {gateway && (
          <>
            <label>
              API Key{existing ? ' · 留空保留原密钥' : ''}
              <input
                type="password"
                aria-label="网关密钥"
                maxLength={4096}
                autoComplete="new-password"
                spellCheck={false}
                placeholder={existing ? '已加密保存，输入新值可更换' : '输入该网关专用密钥'}
                value={secret}
                onChange={e => setSecret(e.target.value)}
              />
            </label>
            <div className="selection-tip">
              <ShieldCheck size={15} />
              密钥由本机系统加密。运行时会交给选中的 CLI，其子进程也可能读取，请只使用可信的 CLI 和网关。
            </div>
          </>
        )}
        <label>
          模型 ID · 每行一个，首行为默认选择
          <textarea
            aria-label="来源模型"
            rows={3}
            spellCheck={false}
            placeholder={adapter.model}
            value={draft.models.join('\n')}
            onChange={e => edit({ ...draft, models: e.target.value.split('\n') })}
          />
        </label>
        {issue && (
          <div role="alert" className="red">
            {issue}
          </div>
        )}
      </>
    )
  }
  const scope = initial ?? execution(value, {})
  const list = [...value.sources].sort((a, b) => Number(matches(b)) - Number(matches(a)))
  return (
    <>
      <div className="row">
        <h2 className="grow">模型来源</h2>
        <Button className="primary" onClick={() => start(create(scope.agent, scope.sandbox))}>
          <CirclePlus size={15} />
          添加来源
        </Button>
      </div>
      <p className="hint">每个来源属于一个 Agent 和运行环境。常规配置与各个沙箱分开管理。</p>
      <div className="decision">
        <Link2 size={17} />
        <div>
          <b>跟随 CLI 配置</b>
          <p>
            直接使用当前环境的官方账号或已配置的第三方服务，无需重复添加。要在同一环境切换多个来源，可在这里添加。
          </p>
        </div>
      </div>
      <div>
        {list.map(src => (
          <div className="library-item" key={src.id}>
            <span className="glyph blue">
              <AgentIcon agent={src.agent} size={17} />
            </span>
            <div className="grow">
              <div className="row">
                <strong className="ellipsis">{src.name}</strong>
                <small>{modeNames[src.mode]}</small>
                {src.mode === 'gateway' && <KeyRound size={12} />}
              </div>
              <p className="ellipsis" title={src.models.join('、')}>
                {names[src.agent]} · {envName(src)} · {src.models.join('、')}
              </p>
              <div className="library-meta">
                {src.models.length} 个模型 · {linked(src).length} 个关联设置
              </div>
            </div>
            {matches(src) && (
              <Button className="small" onClick={() => initial?.pick?.(src)}>
                使用
              </Button>
            )}
            <IconButton title={'编辑 ' + src.name} onClick={() => start(src)}>
              <Pencil size={15} />
            </IconButton>
            <IconButton title={'移除 ' + src.name} onClick={() => remove(src)}>
              <Trash2 size={15} />
            </IconButton>
          </div>
        ))}
      </div>
    </>
  )
}
