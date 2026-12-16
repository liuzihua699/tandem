import { UpdatePanel } from './Updates'
import { useState, useEffect } from 'react'
import {
  BookOpen,
  LoaderCircle,
  CircleCheck,
  FolderOpen,
  Telescope,
  Settings2,
  Monitor,
  Network,
  Box,
  Users,
  Waypoints,
  Bot as BotIcon,
  Cpu,
  ArrowUpRight,
  Download,
  MessageSquarePlus,
  ExternalLink,
  Terminal,
  AlertCircle,
} from 'lucide-react'
import { agents, skills, names, settingsSchema, type Persona, type ModelSource } from '../shared/types'
import type { Agent, AgentConfig, Bot, Profile, Probe, Settings, Skill } from '../shared/types'
import { catalog, packageSpec } from '../shared/catalog'
import { matt } from '../shared/prompts'
import { Button, Select, Modal, AgentIcon, cn, api, CopyButton, useStudio } from './ui'
import { AgentSelect, ModelField } from './Agents'
import { Sandboxes } from './Sandboxes'
import { BotLibrary, Profiles } from './Library'
import { Sources, type SourcePicker } from './Sources'
import { Personas } from './Personas'
import { withPersona, linkedLibrary } from '../shared/bots'
import { describeExecution, updateBinding } from '../shared/execution'
export function AgentPick({
  value,
  onChange,
  inherit = false,
}: {
  value?: Agent
  onChange: (a: Agent) => void
  inherit?: boolean
}) {
  return <AgentSelect value={value} change={a => onChange(a!)} inherit={inherit} />
}
type Tab = 'sandboxes' | 'desktop' | 'agents' | 'bots' | 'profiles' | 'sources' | 'personas'
export function SettingsPanel({
  tab,
  initial,
  sandbox,
  pickSource,
}: {
  tab?: Tab
  initial?: Agent
  sandbox?: string
  pickSource?: (s: ModelSource) => void
}) {
  const { open, settings, sync, probes, toast, confirm, newChat, flow, surface } = useStudio()
  const [value, set] = useState(settings)
  const [section, select] = useState<Tab>(tab || 'desktop')
  const [botDraft, editBot] = useState<Bot>()
  const [profileDraft, editProfile] = useState<Profile>()
  const [cardDraft, editCard] = useState<Persona>()
  const [picker, setPicker] = useState<SourcePicker | undefined>(() =>
    initial && tab === 'sources'
      ? {
          agent: initial,
          sandbox,
          pick: pickSource
            ? s => {
                pickSource(s)
                open(null)
              }
            : undefined,
        }
      : undefined,
  )
  const [returnTo, back] = useState<'bots' | 'profiles'>()
  const [a, choose] = useState<Agent>(initial || settings.defaultAgent)
  const [result, show] = useState<Probe>()
  const [busy, setBusy] = useState('')
  const [error, fail] = useState('')
  const cfg = value.agents[a],
    pkg = catalog[a]
  const found = result || (JSON.stringify(cfg) === JSON.stringify(settings.agents[a]) ? probes[a] : undefined)
  const dirty = JSON.stringify(value) !== JSON.stringify(settings)
  const edit = (changes: Partial<AgentConfig>) => {
    show(undefined)
    fail('')
    set({ ...value, agents: { ...value.agents, [a]: { ...cfg, ...changes } } })
  }
  function navigate(next: Tab, agent?: Agent) {
    if (busy) return
    fail('')
    show(undefined)
    select(next)
    if (next !== 'sources') setPicker(undefined)
    if (agent) choose(agent)
  }
  function manageSource(agent: Agent, sandbox?: string) {
    const target = section
    const pick = (s: ModelSource) => {
      const route = { agent: s.agent, sandbox: s.sandbox, model: s.models[0], sourceId: s.id }
      if (target === 'bots' && botDraft) editBot(updateBinding(botDraft, route).bot)
      if (target === 'profiles' && profileDraft) editProfile({ ...profileDraft, ...route })
      navigate(target)
    }
    setPicker({ agent, sandbox, pick })
    navigate('sources')
  }
  async function save(next = value, credential?: { id: string; secret: string }) {
    const parsed = settingsSchema.safeParse(next)
    if (!parsed.success) throw Error('请检查设置 · ' + parsed.error.issues[0].message)
    const updated = linkedLibrary(parsed.data)
    await api({ cmd: 'saveSettings', value: updated, credential })
    set(updated)
    await sync()
    toast('设置已保存')
  }
  async function leave(where: () => void) {
    if (busy) return
    if (dirty) {
      if (
        !(await confirm({
          title: '保存更改后继续？',
          body: '当前设置尚未保存。也可返回后点击「取消」放弃本次修改。',
          ok: '保存并继续',
        }))
      )
        return
      await save()
    }
    where()
  }
  function close() {
    if (!busy) open(null)
  }
  async function handle(action: 'test' | 'install' | 'config' | 'project') {
    if (busy) return
    const host = cfg.host === 'wsl' ? 'wsl' : 'native'
    if (
      action === 'install' &&
      !(await confirm({
        title: '下载并安装 ' + names[a] + '？',
        body:
          '从 npm 官方注册表安装 ' +
          packageSpec(a) +
          '。\\n运行环境为 ' +
          (host === 'wsl' ? 'WSL ' + (cfg.distro || '默认发行版') : 'Windows 本机') +
          '，需要 Node.js ' +
          pkg.node +
          '。' +
          (pkg.scripts ? '安装时会运行该软件包的安装脚本。' : '已禁用 npm 安装脚本。') +
          '\\n\\n使用 Tandem 独立目录，已有全局版本保持不变。完成后会检测并填写路径，保存设置后生效。',
        ok: '下载并安装',
      }))
    )
      return
    setBusy(action)
    fail('')
    try {
      if (action === 'config' || action === 'project') {
        await api({
          cmd: 'configureAgent',
          agent: a,
          value: cfg,
          flow: action === 'project' ? flow.id : undefined,
        })
        toast('请在 ' + names[a] + ' 的窗口中完成配置。')
        return
      }
      if (action === 'install') {
        const p = await api<Probe>({ cmd: 'installAgent', agent: a, host, distro: cfg.distro })
        edit({ host: p.host, executable: p.path })
        show(p)
        toast('已完成安装和版本检测。请保存设置。')
      } else show(await api<Probe>({ cmd: 'probe', agent: a, value: cfg }))
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const menu = (k: Tab, title: string, Icon: typeof Monitor) => (
    <button disabled={!!busy} className={cn('choice', section === k && 'picked')} onClick={() => navigate(k)}>
      <Icon size={16} />
      {title}
    </button>
  )
  const editor = section === 'agents' || section === 'desktop'
  return (
    <Modal
      title="工作台设置"
      size="large settings control-room"
      icon={Settings2}
      onClose={close}
      footer={
        editor ? (
          <>
            <span className="grow hint">
              {busy === 'install'
                ? '正在安装，请保持窗口开启。'
                : dirty
                  ? '有尚未保存的更改'
                  : '设置保存在本机。'}
            </span>
            <Button disabled={!!busy} onClick={close}>
              取消
            </Button>
            <Button
              className="primary"
              disabled={!!busy}
              onClick={async () => {
                await save()
                if (returnTo && section === 'agents') {
                  navigate(returnTo)
                  back(undefined)
                } else close()
              }}
            >
              {returnTo && section === 'agents' ? '保存并返回' : '保存设置'}
            </Button>
          </>
        ) : undefined
      }
    >
      <div className="split">
        <aside className="choice-list">
          {menu('desktop', '通用', Monitor)}
          {menu('bots', 'Bots', BotIcon)}
          {menu('personas', '角色库', Users)}
          {menu('profiles', '执行器方案', Cpu)}
          {menu('sandboxes', 'Agent 沙箱', Box)}
          {menu('sources', '模型来源', Waypoints)}
          <button
            disabled={!!busy}
            className="choice"
            onClick={() => leave(() => open({ name: 'templates' }))}
          >
            <Network size={16} />
            流程编排
            <span className="grow" />
            <ArrowUpRight size={13} />
          </button>
          <button disabled={!!busy} className="choice" onClick={() => leave(() => open({ name: 'skills' }))}>
            <BookOpen size={16} />
            Matt 技能库
            <span className="grow" />
            <ArrowUpRight size={13} />
          </button>
          <h4>
            Agent 安装与配置
            <small>
              {agents.filter(k => probes[k]?.ok).length}/{agents.length}
            </small>
          </h4>
          {agents.map(k => (
            <button
              disabled={!!busy}
              className={cn('choice', section === 'agents' && k === a && 'picked')}
              key={k}
              onClick={() => navigate('agents', k)}
            >
              <AgentIcon agent={k} />
              <span className="grow ellipsis">{names[k]}</span>
              {probes[k]?.ok ? (
                <i className="dot live" />
              ) : probes[k] ? (
                <Download size={13} />
              ) : (
                <LoaderCircle size={13} className="spin" />
              )}
            </button>
          ))}
        </aside>
        <div className="choice-detail form" key={section + a}>
          {section === 'sources' ? (
            <Sources value={value} save={save} initial={picker} />
          ) : section === 'personas' ? (
            <Personas
              value={value}
              save={save}
              draft={cardDraft}
              edit={editCard}
              createBot={p => {
                editBot(withPersona({ id: crypto.randomUUID(), name: '', role: '', instructions: '' }, p))
                navigate('bots')
              }}
            />
          ) : section === 'sandboxes' ? (
            <Sandboxes value={value} busy={busy} setBusy={setBusy} save={save} />
          ) : section === 'bots' ? (
            <BotLibrary
              value={value}
              save={save}
              draft={botDraft}
              edit={editBot}
              manageRoles={() => navigate('personas')}
              manageSource={manageSource}
              configure={id => {
                back('bots')
                navigate('agents', id)
              }}
            />
          ) : section === 'profiles' ? (
            <Profiles
              value={value}
              save={save}
              draft={profileDraft}
              edit={editProfile}
              manageSource={manageSource}
              configure={id => {
                back('profiles')
                navigate('agents', id)
              }}
            />
          ) : section === 'desktop' ? (
            <>
              <h2>通用</h2>
              <UpdatePanel
                automatic={value.automaticUpdates !== false}
                change={automaticUpdates => set({ ...value, automaticUpdates })}
                locked={!!busy || dirty}
              />
              <div className="field-grid">
                <label>
                  主题
                  <Select
                    aria-label="主题"
                    value={value.theme}
                    onChange={e => set({ ...value, theme: e.target.value as Settings['theme'] })}
                  >
                    <option value="light">浅色</option>
                    <option value="dark">深色</option>
                    <option value="system">跟随系统</option>
                  </Select>
                </label>
                <label>
                  工作台默认方案
                  <Select
                    aria-label="工作台默认方案"
                    value={value.defaultProfileId || ''}
                    onChange={e => set({ ...value, defaultProfileId: e.target.value || undefined })}
                  >
                    <option value="">使用常规 Agent</option>
                    {value.profiles.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                </label>
              </div>
              <div className="installer-box workspace-default">
                <div className="row">
                  <b className="grow">{value.defaultProfileId ? '默认执行方式' : '默认 Agent'}</b>
                  <button className="text-action" onClick={() => navigate('profiles')}>
                    管理执行器方案
                  </button>
                </div>
                {value.defaultProfileId ? (
                  <strong>{describeExecution(value, {})}</strong>
                ) : (
                  <AgentPick
                    value={value.defaultAgent}
                    onChange={defaultAgent => set({ ...value, defaultAgent })}
                  />
                )}
                <small>用于新对话和跟随工作台的 Bot，已有节点与对话保留原配置。</small>
              </div>
              <div className="field-grid">
                <label>
                  并发上限 · 1 至 5
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={value.concurrency || ''}
                    onChange={e => set({ ...value, concurrency: Number(e.target.value) })}
                  />
                </label>
                <label>
                  超时分钟 · 1 至 240
                  <input
                    type="number"
                    min={1}
                    max={240}
                    value={value.timeout || ''}
                    onChange={e => set({ ...value, timeout: Number(e.target.value) })}
                  />
                </label>
              </div>
              <p className="hint">
                需求与独立对话共享并发上限。同一目录的写入依次执行，隔离的 Git 副本可并行。
              </p>
              <hr />
              <h3>工作方式</h3>
              <div className="menu-strip">
                <button onClick={() => navigate('profiles')}>
                  <Cpu size={17} />
                  <span>执行器方案</span>
                  <small>组合环境、Agent 和模型</small>
                </button>
                <button onClick={() => navigate('bots')}>
                  <BotIcon size={17} />
                  <span>Bots</span>
                  <small>组合角色和执行器</small>
                </button>
                <button onClick={() => leave(() => open({ name: 'templates' }))}>
                  <Network size={17} />
                  <span>流程编排</span>
                  <small>配置阶段和节点</small>
                </button>
              </div>
              <hr />
              <h3>本机数据</h3>
              <p className="hint">
                工作台在本机保存资料、对话和运行输入，未额外加密。请求由所选 CLI
                发给其模型服务。账户凭据在对应 CLI 中配置。
              </p>
              <div>
                <Button onClick={() => api({ cmd: 'open', what: 'data' })}>
                  <FolderOpen size={15} />
                  打开数据目录
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="row">
                <AgentIcon agent={a} size={21} />
                <h2 className="grow">{names[a]}</h2>
                <Button className="small" disabled={!!busy} onClick={() => handle('test')}>
                  {busy === 'test' ? <LoaderCircle className="spin" size={14} /> : <Telescope size={14} />}
                  检测 CLI
                </Button>
                {found?.ok && (
                  <Button
                    className="small primary"
                    disabled={!!busy}
                    onClick={() => leave(() => newChat({ agent: a, root: '' }))}
                  >
                    <MessageSquarePlus size={14} />
                    发起对话
                  </Button>
                )}
              </div>
              <div className={cn('probe-result', found?.ok ? 'green' : found ? 'orange' : 'gray')}>
                {found?.ok ? (
                  <CircleCheck size={16} />
                ) : found ? (
                  <AlertCircle size={16} />
                ) : (
                  <LoaderCircle className="spin" size={15} />
                )}
                <div className="grow">
                  <b>
                    {found?.ok
                      ? (found.host === 'wsl' ? 'WSL' : '本机') + ' · ' + found.version
                      : found
                        ? '未检测到兼容的 CLI'
                        : dirty
                          ? '配置已修改，请检测'
                          : '正在检测'}
                  </b>
                  <p>{found?.ok ? found.path : found?.error || '检测只检查版本和路径，不会验证模型账户。'}</p>
                </div>
              </div>
              <div className="field-grid">
                <label>
                  运行环境
                  <Select
                    aria-label="运行环境"
                    disabled={!!busy}
                    value={cfg.host}
                    onChange={e => edit({ host: e.target.value as AgentConfig['host'], executable: '' })}
                  >
                    <option value="auto">自动查找 · 优先本机</option>
                    <option value="native">Windows 本机</option>
                    <option value="wsl">WSL</option>
                  </Select>
                </label>
                {cfg.host !== 'native' && (
                  <label>
                    WSL 发行版
                    <input
                      disabled={!!busy}
                      value={cfg.distro}
                      placeholder="留空使用默认发行版"
                      onChange={e => edit({ distro: e.target.value })}
                    />
                  </label>
                )}
              </div>
              <div className="field">
                <div className="row">
                  <b className="grow">
                    {found?.ok ? '安装与配置' : '下载安装'} · Node.js {pkg.node}
                  </b>
                  <button className="text-action" onClick={() => api({ cmd: 'agentGuide', agent: a })}>
                    官方指南 <ExternalLink size={12} />
                  </button>
                </div>
                <div className="installer-box">
                  <p className="hint">
                    {packageSpec(a)} · {cfg.host === 'wsl' ? '安装到 WSL 用户目录' : '安装到本机 Tandem 目录'}
                  </p>
                  <div className="row">
                    <Button
                      disabled={!!busy}
                      className={cn('small', !found?.ok && 'primary')}
                      onClick={() => handle('install')}
                    >
                      {busy === 'install' ? (
                        <LoaderCircle size={14} className="spin" />
                      ) : (
                        <Download size={14} />
                      )}
                      {busy === 'install' ? '下载与安装中…' : found?.ok ? '安装独立版本' : '下载并安装'}
                    </Button>
                    <Button
                      className="small"
                      disabled={!!busy || !found?.ok}
                      onClick={() => handle('config')}
                    >
                      <Terminal size={14} />
                      登录与配置
                    </Button>
                    <button className="text-action" onClick={() => api({ cmd: 'nodeGuide' })}>
                      获取 Node.js
                    </button>
                  </div>
                  <p className="hint">{pkg.setup}</p>
                  {a === 'gemini' &&
                    found?.ok &&
                    !flow.demo &&
                    (surface === 'flow' || (surface === 'chat' && flow.chat?.bound)) && (
                      <Button
                        disabled={!!busy}
                        title={flow.root}
                        className="small"
                        onClick={() => handle('project')}
                      >
                        <FolderOpen size={14} />
                        在当前工程中打开 Gemini CLI
                      </Button>
                    )}
                </div>
              </div>
              {error && <div className="warning-block">{error}</div>}
              <div className="field">
                <label htmlFor="cli-path">
                  可执行文件 <small>留空自动发现</small>
                </label>
                <div className="row">
                  <input
                    id="cli-path"
                    disabled={!!busy}
                    value={cfg.executable}
                    maxLength={2048}
                    placeholder={cfg.host === 'wsl' ? '/home/user/.local/bin/' + a : '仅路径，不含参数或密钥'}
                    onChange={e => edit({ executable: e.target.value.trim() })}
                  />
                  {cfg.host !== 'wsl' && (
                    <Button
                      disabled={!!busy}
                      onClick={async () => {
                        const executable = await api<string | null>({ cmd: 'pick', kind: 'executable' })
                        if (executable) edit({ executable, host: 'native' })
                      }}
                    >
                      浏览
                    </Button>
                  )}
                </div>
              </div>
              <div className="field">
                <b>默认模型 ID</b>
                <ModelField
                  agent={a}
                  cfg={cfg}
                  label="默认模型 ID"
                  value={cfg.model}
                  change={model => edit({ model })}
                  lookup
                  disabled={!!busy}
                  placeholder="留空沿用 CLI 配置"
                />
              </div>
              {a === 'dsh' || a === 'opencode' ? (
                <div className="warning-block">
                  {a === 'dsh'
                    ? 'DSH 可填「提供方/模型 ID」，仅填 ID 时使用 deepseek-official。留空沿用 headless 默认值。请在 headless 或共享配置中启用对应提供方。'
                    : 'OpenCode 只读任务使用 plan 角色。'}
                  执行权限还受本机 CLI 配置影响，请只连接可信工程。
                </div>
              ) : (
                <p className="hint">
                  可选择建议模型或填写自定义 ID。模型是否可用取决于当前 CLI 和账户。
                  {pkg.list ? '点刷新从 CLI 读取目录。' : ''}
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}

export function SkillBrowser({ skill }: { skill?: Skill }) {
  const { open } = useStudio()
  const [current, select] = useState<Skill>(skill || 'grill-with-docs')
  const [raw, set] = useState('')
  useEffect(() => {
    let live = true
    set('')
    void api<string>({ cmd: 'skill', skill: current }).then(text => {
      if (live) set(text)
    })
    return () => {
      live = false
    }
  }, [current])
  return (
    <Modal
      title="Matt 技能库"
      sub={'Matt Pocock · ' + skills.length + ' 项内置技能 · MIT'}
      icon={BookOpen}
      size="large skills"
      onClose={() => open(null)}
    >
      <div className="split">
        <aside className="choice-list">
          {skills.map(k => (
            <button className={cn('choice', k === current && 'picked')} key={k} onClick={() => select(k)}>
              {k}
            </button>
          ))}
        </aside>
        <div className="choice-detail form" key={current}>
          <div className="row">
            <h2 className="grow">{current}</h2>
            <CopyButton text={raw} />
          </div>
          <div className="decision">
            <BookOpen size={17} />
            <div>
              <b>工作台用法</b>
              <p>{matt[current]}</p>
            </div>
          </div>
          <p className="hint">
            在节点设置中选择技能。实际运行会注入对应的中文指引与适用的原文片段，完整输入可在节点「上下文」中查看。
          </p>
          <h4>原版 SKILL.md</h4>
          <pre className="skill-source">{raw}</pre>
        </div>
      </div>
    </Modal>
  )
}
