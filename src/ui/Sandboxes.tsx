import { useRef, useState } from 'react'
import {
  ArrowLeft,
  Box,
  Check,
  CirclePlus,
  Download,
  FolderOpen,
  MessageSquarePlus,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from 'lucide-react'
import {
  type Sandbox,
  type Settings,
  type Probe,
  names,
  skills,
  sandboxSchema,
  localSkillSchema,
} from '../shared/types'
import { sandboxTools, uniqueReaderDomains } from '../shared/mcp'
import { McpGrants, McpOverview } from './Mcp'
import { catalog, packageSpec } from '../shared/catalog'
import { matt } from '../shared/prompts'
import { defaultExecution } from '../shared/bots'
import { AgentSelect } from './Agents'
import { AgentIcon, Button, IconButton, cn, api, useStudio } from './ui'

type Props = {
  value: Settings
  busy: string
  setBusy: (v: string) => void
  save: (v: Settings) => Promise<void>
}
export function Sandboxes({ value, busy, setBusy, save }: Props) {
  const { confirm, toast, newChat } = useStudio()
  const [draft, edit] = useState<Sandbox>()
  const [error, fail] = useState('')
  const [installed, remember] = useState('')
  const [checked, mark] = useState<Record<string, string>>({})
  const input = useRef<HTMLInputElement>(null)
  const existing = draft && value.sandboxes.find(b => b.id === draft.id)
  const linked = (box: Sandbox) =>
    [...value.profiles, ...value.bots, ...value.sources].filter(b => b.sandbox === box.id)
  async function action(box: Sandbox, op: 'configure' | 'check' | 'folder') {
    setBusy(box.id)
    fail('')
    try {
      const result = await api<Probe | undefined>({ cmd: 'sandbox', op, id: box.id })
      if (op === 'check' && result?.ok) {
        mark(s => ({ ...s, [box.id]: result.version }))
        toast('独立 CLI 正常 · ' + result.version)
      }
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  async function store() {
    if (!draft || busy) return
    const items = sandboxTools(draft)
    if (items.length > 12 || new Set(items.map(n => n.trim().toLowerCase())).size !== items.length) {
      fail('一个沙箱可连接 12 个 MCP，服务名称不能重复。')
      return
    }
    if (!uniqueReaderDomains(draft.grants)) {
      fail('请为每个链接读取工具设置不同的域名。最多一个工具可留空，用于其他域名。')
      return
    }
    const parsed = sandboxSchema.safeParse(draft)
    if (!parsed.success) {
      fail(
        '请填写唯一的名称。MCP 标识可用英文字母、数字、短横线与下划线。地址需使用无凭据、无参数的 HTTPS 或本机回环 URL。',
      )
      return
    }
    const box = parsed.data
    const others = value.sandboxes.filter(b => b.id !== box.id)
    if (others.length >= 32 || others.some(b => b.name.toLowerCase() === box.name.toLowerCase())) {
      fail('名称重复或沙箱数量已达 32 个。')
      return
    }
    const create = !existing && installed !== box.id
    const mcpChanged =
      !!box.servers.length && JSON.stringify(existing?.servers) !== JSON.stringify(box.servers)
    const grantsChanged =
      !!box.grants?.length && JSON.stringify(existing?.grants) !== JSON.stringify(box.grants)
    if (
      (create || mcpChanged || grantsChanged) &&
      !(await confirm({
        title: create ? '安装独立的 ' + names[box.agent] + '？' : '信任这些 MCP 服务？',
        body: [
          create
            ? '将在 Tandem 的独立目录通过 npm 安装 ' +
              packageSpec(box.agent) +
              '，需要 Node.js ' +
              catalog[box.agent].node +
              '。' +
              (catalog[box.agent].scripts ? '此包会执行安装脚本。' : '不会运行安装脚本。') +
              '需单独登录。'
            : '',
          grantsChanged
            ? '已选服务可在本机执行程序或访问网络，工具结果将提供给模型。完整调用允许 Agent 自选参数，可能修改外部资源。请核对授权范围。\n' +
              box.grants
                ?.map(
                  g =>
                    g.name +
                    ' · ' +
                    [g.reader && g.reader.tool + '（本轮链接）', ...g.tools.map(t => t + '（完整调用）')]
                      .filter(Boolean)
                      .join('、'),
                )
                .join('\n')
            : '',
          mcpChanged
            ? '仅连接你信任的服务。MCP 可能读取任务内容或在 CLI 权限之外操作外部资源。\n' +
              box.servers.map(s => s.name + ' · ' + s.url).join('\n')
            : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
        ok: create ? '下载并创建' : '保存服务',
      }))
    )
      return
    setBusy('save')
    fail('')
    try {
      if (create) {
        const p = await api<Probe>({ cmd: 'installSandbox', value: box })
        remember(box.id)
        mark(prev => ({ ...prev, [box.id]: p.version }))
      }
      await save({ ...value, sandboxes: [box, ...others] })
      edit(undefined)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  async function remove(box: Sandbox) {
    const refs = linked(box)
    if (refs.length) {
      fail('请先为以下关联项更换环境：' + refs.map(v => v.name).join('、'))
      return
    }
    if (
      await confirm({
        title: '移除沙箱「' + box.name + '」？',
        body: '仅移除本机工作台的登记，保留磁盘上的登录资料和文件。引用这个沙箱的旧节点或对话将暂停，直到重新指定环境。',
        ok: '移除沙箱',
        danger: true,
      })
    ) {
      await save({ ...value, sandboxes: value.sandboxes.filter(v => v.id !== box.id) })
      fail('')
    }
  }
  if (draft) {
    const box = draft
    const update = (changes: Partial<Sandbox>) => {
      edit({ ...box, ...changes })
      fail('')
    }
    const local = box.localSkills ?? []
    async function importSkill(file: File) {
      setBusy('skill')
      try {
        if (!/\.md$/i.test(file.name) || file.size > 64000)
          throw Error('请选择小于 64 KB 的 Markdown 技能文件。')
        const content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()).trim()
        const meta = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1]
        const name =
          meta
            ?.match(/^name:[ \t]*([^\r\n]+)$/m)?.[1]
            .trim()
            .replace(/^['"]|['"]$/g, '') || file.name.replace(/\.md$/i, '')
        const item = localSkillSchema.safeParse({ name, content })
        if (!item.success) throw Error('请检查技能名称和文件正文，最多 16000 个字符。')
        if (local.some(s => s.name.toLowerCase() === name.toLowerCase()))
          throw Error('已存在同名技能，请先移除旧版。')
        update({ localSkills: [...local, item.data] })
      } catch (e) {
        fail((e as Error).message)
      } finally {
        setBusy('')
      }
    }
    return (
      <>
        <div className="row">
          <IconButton
            disabled={!!busy}
            title="返回沙箱列表"
            onClick={() => {
              edit(undefined)
              fail('')
            }}
          >
            <ArrowLeft size={16} />
          </IconButton>
          <h2 className="grow">{existing ? '配置沙箱' : '新建 Agent 沙箱'}</h2>
          <Button className="primary" disabled={!!busy || !box.name.trim()} onClick={store}>
            {existing ? <Check size={15} /> : <Download size={15} />}
            {busy ? '处理中…' : existing ? '保存沙箱' : '下载并创建'}
          </Button>
        </div>
        <fieldset className="sandbox-edit" disabled={!!busy}>
          <div className="field-grid">
            <label>
              沙箱名称
              <input
                aria-label="沙箱名称"
                value={box.name}
                placeholder="例如，接口审查专用"
                maxLength={90}
                autoFocus
                onChange={e => update({ name: e.target.value })}
              />
            </label>
            <label>
              Agent
              <AgentSelect
                independent
                label="沙箱 Agent"
                value={box.agent}
                disabled={!!existing || installed === box.id}
                change={a => update({ agent: a!, servers: [], grants: undefined, reviewMcp: undefined })}
              />
            </label>
          </div>
          <div className="decision">
            <ShieldCheck size={17} />
            <div>
              <b>{names[box.agent]} · Windows 独立安装</b>
              <p>
                {packageSpec(box.agent)} · Node.js {catalog[box.agent].node}
                。使用独立主目录、登录和缓存。不会复制个人 Agent 的配置。
              </p>
            </div>
          </div>
          <div>
            <div className="row">
              <b className="grow">Matt 技能 · {box.skills.length}</b>
              <button
                className="text-action"
                type="button"
                disabled={!box.skills.length}
                onClick={() => update({ skills: [] })}
              >
                清空
              </button>
            </div>
            <p className="hint">只向该环境注入所选的技能指引。节点职责和 Bot 指令仍会传入。</p>
            <div className="sandbox-skills">
              {skills.map(k => (
                <label
                  key={k}
                  title={matt[k]}
                  className={cn('doc-option', box.skills.includes(k) && 'chosen')}
                >
                  <input
                    type="checkbox"
                    value={k}
                    checked={box.skills.includes(k)}
                    onChange={() =>
                      update({
                        skills: box.skills.includes(k) ? box.skills.filter(x => x !== k) : [...box.skills, k],
                      })
                    }
                  />
                  {k}
                </label>
              ))}
            </div>
          </div>
          <div>
            <div className="row">
              <b className="grow">自定义技能 · {local.length}</b>
              <input
                hidden
                type="file"
                accept=".md"
                aria-label="本地技能文件"
                ref={input}
                onChange={e => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) void importSkill(f)
                }}
              />
              <Button className="small" disabled={local.length >= 8} onClick={() => input.current?.click()}>
                <Plus size={14} />
                导入 SKILL.md
              </Button>
            </div>
            <p className="hint">
              仅保存并发送你选中的 Markdown 正文，不导入同目录脚本和其他文件。请先检查内容，避免包含密钥。
            </p>
            {local.map((item, i) => (
              <div className="row local-skill" key={item.name}>
                <details className="grow">
                  <summary>
                    {item.name} · {item.content.length} 字符
                  </summary>
                  <pre>{item.content}</pre>
                </details>
                <IconButton
                  title={'移除技能 ' + item.name}
                  onClick={() => update({ localSkills: local.filter((_, j) => j !== i) })}
                >
                  <X size={14} />
                </IconButton>
              </div>
            ))}
          </div>
          {box.agent === 'codex' ? (
            <div>
              <div className="row">
                <b className="grow">MCP 服务 · {sandboxTools(box).length}</b>
                <Button
                  className="small"
                  disabled={sandboxTools(box).length >= 12}
                  onClick={() => update({ servers: [...box.servers, { name: '', url: '' }] })}
                >
                  <Plus size={14} />
                  添加 MCP
                </Button>
              </div>
              <McpGrants
                value={box.grants ?? []}
                legacy={box.reviewMcp}
                update={grants =>
                  update({ grants: grants.length ? grants : undefined, reviewMcp: undefined })
                }
              />
              <p className="hint">
                其他服务可通过「添加 MCP」配置 Streamable HTTP。请使用 HTTPS 或本机地址，勿填写密钥。
              </p>
              {box.servers.map((s, i) => (
                <div className="row mcp-entry" key={i}>
                  <input
                    aria-label={'MCP 名称 ' + (i + 1)}
                    placeholder="名称"
                    value={s.name}
                    maxLength={48}
                    onChange={e =>
                      update({
                        servers: box.servers.map((v, j) => (i === j ? { ...v, name: e.target.value } : v)),
                      })
                    }
                  />
                  <input
                    aria-label={'MCP 地址 ' + (i + 1)}
                    className="grow"
                    placeholder="https://example.com/mcp"
                    value={s.url}
                    onChange={e =>
                      update({
                        servers: box.servers.map((v, j) => (i === j ? { ...v, url: e.target.value } : v)),
                      })
                    }
                  />
                  <IconButton
                    title="移除 MCP"
                    onClick={() => update({ servers: box.servers.filter((_, j) => j !== i) })}
                  >
                    <X size={14} />
                  </IconButton>
                </div>
              ))}
            </div>
          ) : (
            <p className="hint">该工具的 MCP 请在沙箱内按 CLI 指引设置。内置的 MCP 列表只管理 Codex。</p>
          )}
          <p className="hint">
            此处隔离 CLI
            与配置。进程仍以本机账户运行，工程规则、系统凭据和外部服务权限取决于各工具。只运行可信工具和工程。
          </p>
        </fieldset>
        {error && <div className="warning-block">{error}</div>}
      </>
    )
  }
  return (
    <>
      <div className="row">
        <h2 className="grow">Agent 沙箱</h2>
        <Button
          className="primary"
          disabled={!!busy}
          onClick={() => {
            edit({
              id: crypto.randomUUID(),
              agent: defaultExecution(value).agent,
              name: '',
              servers: [],
              skills: [],
            })
            fail('')
          }}
        >
          <CirclePlus size={15} />
          新建沙箱
        </Button>
      </div>
      <p className="hint">
        同一款 Agent 可以有多份独立安装。创建后单独登录，再在
        Bot、执行器方案、节点或新对话的「运行环境」中选择。
      </p>
      {error && <div className="warning-block">{error}</div>}
      <McpOverview />
      {!value.sandboxes.length && (
        <div className="decision">
          <Box size={19} />
          <div>
            <b>从一份干净的 Codex 开始</b>
            <p>
              可为需求研读选择 domain-modeling 和本机发现的文档读取工具，也可为 CR 只选
              code-review。个人配置和登录目录不会复制进来。
            </p>
          </div>
        </div>
      )}
      {value.sandboxes.map(box => (
        <div className="sandbox-box" key={box.id}>
          <div className="row">
            <AgentIcon agent={box.agent} size={18} />
            <b className="grow ellipsis">{box.name}</b>
            <IconButton
              disabled={!!busy}
              title={'配置 ' + box.name}
              onClick={() => {
                edit(box)
                fail('')
              }}
            >
              <Pencil size={15} />
            </IconButton>
            <IconButton disabled={!!busy} title="打开独立目录" onClick={() => action(box, 'folder')}>
              <FolderOpen size={15} />
            </IconButton>
            <IconButton disabled={!!busy} title={'移除 ' + box.name} onClick={() => remove(box)}>
              <Trash2 size={15} />
            </IconButton>
          </div>
          <p>
            {names[box.agent]} · {box.skills.length + (box.localSkills?.length ?? 0)} 项技能 ·{' '}
            {sandboxTools(box).length} 个托管 MCP{box.reviewMcp ? '（旧授权待确认）' : ''} ·{' '}
            {linked(box).length} 个关联设置
          </p>
          {checked[box.id] && <small>{checked[box.id]}</small>}
          <div className="row">
            <Button className="small" disabled={!!busy} onClick={() => action(box, 'check')}>
              <RefreshCw size={14} />
              检测 CLI
            </Button>
            <Button className="small" disabled={!!busy} onClick={() => action(box, 'configure')}>
              <Terminal size={14} />
              独立登录与配置
            </Button>
            <span className="grow" />
            <Button
              className="small soft"
              disabled={!!busy}
              onClick={() => newChat({ agent: box.agent, sandbox: box.id, root: '' })}
            >
              <MessageSquarePlus size={14} />
              沙箱对话
            </Button>
          </div>
        </div>
      ))}
    </>
  )
}
