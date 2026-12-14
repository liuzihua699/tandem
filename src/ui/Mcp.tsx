import { useEffect, useState } from 'react'
import { Boxes, Check, ChevronDown, FileText, Plug, RefreshCw, ShieldCheck, X } from 'lucide-react'
import type { Source } from '../shared/types'
import { linkValue, readerSchema, reference, suggestedReader } from '../shared/mcp'
import type { Catalog, Service, Grant, ToolInfo, Reader } from '../shared/mcp'
import { api, Button, IconButton, Select, cn, useStudio } from './ui'

const likelyReader = (tool: ToolInfo) => tool.readOnly || /^(get|read|fetch|load)/i.test(tool.name)

function useCatalog(preferred?: string) {
  const [catalog, set] = useState<Catalog>()
  const [id, select] = useState(preferred ?? '')
  const [tools, show] = useState<ToolInfo[]>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const services = catalog?.services ?? []
  const service = services.find(s => s.id === id) ?? services.find(s => !s.issue) ?? services[0]
  function pick(id: string) {
    select(id)
    show(undefined)
    fail('')
  }
  async function refresh() {
    wait(true)
    show(undefined)
    fail('')
    try {
      set(await api<Catalog>({ cmd: 'discoverMcp' }))
    } catch {
      fail('无法发现本机注册的 MCP 服务，请重试。')
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    void refresh()
  }, [])
  async function check() {
    if (!service || service.issue || busy) return
    fail('')
    wait(true)
    try {
      const items = await api<ToolInfo[]>({ cmd: 'checkMcp', server: reference(service) })
      show(items)
      return items
    } catch (e) {
      show(undefined)
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return {
    services,
    service,
    tools,
    busy,
    error,
    pick,
    refresh,
    check,
    warnings: catalog?.warnings ?? [],
    loaded: !!catalog,
  }
}
type Library = ReturnType<typeof useCatalog>
export function McpOverview() {
  const lib = useCatalog()
  return (
    <details className="mcp-overview">
      <summary>
        <Boxes size={15} />
        本机 MCP 服务 <b>{lib.services.length}</b>
        <span className="grow" />
        <span>{lib.busy ? '正在发现…' : '查看来源'}</span>
        <ChevronDown size={14} />
      </summary>
      <p>自动发现用户级配置。编辑 Codex 沙箱后，可检测并选择要授权的工具。</p>
      <div className="mcp-inventory">
        {lib.services.map(s => (
          <div className="row" key={s.id}>
            <b className="grow ellipsis" title={s.name}>
              {s.name}
            </b>
            <span>{s.source}</span>
            <span>{s.transport}</span>
            {s.issue && (
              <span className="orange" title={s.issue}>
                需检查
              </span>
            )}
          </div>
        ))}
      </div>
      {lib.warnings.map(w => (
        <p key={w}>{w}</p>
      ))}
      {!!lib.error && <p className="red">{lib.error}</p>}
      <Button className="small" disabled={lib.busy} onClick={lib.refresh}>
        <RefreshCw size={13} />
        重新发现
      </Button>
    </details>
  )
}

function ServiceMenu({
  lib,
  blocked,
  after,
}: {
  lib: Library
  blocked?: boolean
  after?: (list: ToolInfo[]) => void
}) {
  const { service, services, busy, tools, error, warnings } = lib
  return (
    <>
      <div className="row mcp-head">
        <Boxes size={15} />
        <b className="grow">本机发现 · {services.length} 个 MCP</b>
        <button type="button" className="text-action" disabled={busy || blocked} onClick={lib.refresh}>
          <RefreshCw size={13} />
          刷新
        </button>
      </div>
      {service ? (
        <div className="row mcp-pick">
          <Select
            aria-label="本机 MCP 服务"
            className="grow"
            value={service.id}
            disabled={busy || blocked}
            onChange={e => lib.pick(e.target.value)}
          >
            {services.map(s => (
              <option key={s.id} value={s.id}>
                {s.name} · {s.source} · {s.transport}
                {s.issue ? ' · 需检查' : ''}
              </option>
            ))}
          </Select>
          <Button
            className="small"
            disabled={busy || !!service.issue || blocked}
            onClick={async () => {
              const items = await lib.check()
              if (items) after?.(items)
            }}
          >
            <Plug size={13} />
            {busy ? '检测中…' : tools ? '重新检测' : '检测工具'}
          </Button>
        </div>
      ) : (
        lib.loaded && <p>未找到用户级 MCP。请先在 Codex、Claude Code 等应用中配置，再刷新列表。</p>
      )}
      {service?.issue ? (
        <p className="red">{service.issue}</p>
      ) : (
        service && (
          <p className="mcp-help">检测会启动本机程序或连接远程服务，只获取工具列表。请只检测可信服务。</p>
        )
      )}
      {warnings.map(w => (
        <p key={w}>{w}</p>
      ))}
      {error && (
        <p className="red" role="alert">
          {error}
        </p>
      )}
      {tools && !tools.length && <p>已连接，服务没有可用工具。请检查来源中的工具白名单。</p>}
    </>
  )
}

function RuleFields({
  value,
  onChange,
  tool,
  preview = false,
}: {
  value: Reader
  onChange: (r: Reader) => void
  tool: ToolInfo
  preview?: boolean
}) {
  return (
    <div className="mcp-rules">
      <label>
        链接参数
        <Select
          aria-label="链接参数"
          value={value.argument}
          onChange={e => onChange({ ...value, argument: e.target.value })}
        >
          {tool.args.map(arg => (
            <option key={arg} value={arg}>
              {arg}
            </option>
          ))}
        </Select>
      </label>
      <label>
        传入内容
        <Select
          aria-label="传入内容"
          value={value.part}
          onChange={e => onChange({ ...value, part: e.target.value as Reader['part'] })}
        >
          <option value="url">网址（去掉查询参数）</option>
          <option value="last">路径末段 ID</option>
        </Select>
      </label>
      {!preview && (
        <label>
          限定域名
          <input
            aria-label="限定域名"
            placeholder="留空匹配其余域名"
            value={value.domain}
            maxLength={253}
            onChange={e => onChange({ ...value, domain: e.target.value })}
          />
        </label>
      )}
      <label>
        正文字段
        <input
          aria-label="正文字段"
          placeholder="自动识别，也可填 data.text"
          value={value.field}
          maxLength={120}
          onChange={e => onChange({ ...value, field: e.target.value })}
        />
      </label>
    </div>
  )
}
function toolCount(g: Grant) {
  return g.tools.length + (g.reader ? 1 : 0)
}
function shortName(s: Service, items: Grant[]) {
  if (!items.some(g => g.name === s.name)) return s.name
  return s.name.slice(0, 39) + '_' + s.id.slice(0, 8)
}
export function McpGrants({
  value,
  update,
  legacy,
}: {
  value: Grant[]
  update: (g: Grant[]) => void
  legacy?: boolean
}) {
  const lib = useCatalog(value[0]?.id)
  const { service, tools } = lib
  const [query, filter] = useState('')
  const chosen = value.find(g => g.id === service?.id)
  const outdated = chosen && chosen.signature !== service?.signature
  const rest = value.filter(g => g !== chosen)
  function apply(change: Partial<Grant>) {
    if (!service || outdated) return
    const next = { ...reference(service), name: shortName(service, rest), tools: [], ...chosen, ...change }
    update(toolCount(next) ? [...rest, next] : rest)
  }
  const rule = chosen?.reader
  const available = tools?.filter(t => t.name.toLowerCase().includes(query.toLowerCase()))
  return (
    <div className="mcp-card">
      {legacy && (
        <p className="warning-block">
          旧版文档授权已停用。请重新选择服务并将读取工具设为「本轮链接」，保存后生效。
        </p>
      )}
      {value.length > 0 && (
        <div className="mcp-chosen">
          {value.map(g => {
            const current = lib.services.find(s => s.id === g.id)
            const stale = lib.loaded && (!current || current.signature !== g.signature || current.issue)
            return (
              <div className="row" key={g.id}>
                <ShieldCheck size={15} />
                <button
                  type="button"
                  className="ellipsis"
                  title={g.name}
                  disabled={lib.busy}
                  onClick={() => {
                    lib.pick(g.id)
                    filter('')
                  }}
                >
                  {g.name}
                </button>
                <span className="grow ellipsis" title={g.tools.join('、')}>
                  {stale ? '需重新授权' : toolCount(g) + ' 个工具' + (g.reader ? ' · 含链接读取' : '')}
                </span>
                <IconButton title={'撤销 ' + g.name} onClick={() => update(value.filter(v => v.id !== g.id))}>
                  <X size={14} />
                </IconButton>
              </div>
            )
          })}
        </div>
      )}
      <ServiceMenu lib={lib} after={() => filter('')} />
      {outdated ? (
        <p className="red">来源配置已变更，请撤销原授权后再选择工具。</p>
      ) : (
        !!tools?.length && (
          <>
            <div className="row mcp-selection">
              <strong className="grow">
                授权工具 · {chosen ? toolCount(chosen) : 0} / {tools.length}
              </strong>
              {tools.length > 5 && (
                <input
                  aria-label="搜索 MCP 工具"
                  type="search"
                  value={query}
                  onChange={e => filter(e.target.value)}
                  placeholder="搜索工具"
                />
              )}
            </div>
            <div className="mcp-tools">
              {available?.map(tool => {
                const reader = rule?.tool === tool.name
                const on = reader || !!chosen?.tools.includes(tool.name)
                const suggested = suggestedReader(tool)
                const selected = chosen?.tools ?? []
                const without = selected.filter(t => t !== tool.name)
                const toggle = (v: boolean) => {
                  if (!v) apply({ tools: without, reader: reader ? undefined : rule })
                  else if (!rule && suggested && likelyReader(tool)) apply({ reader: suggested })
                  else apply({ tools: [...without, tool.name] })
                }
                return (
                  <div key={tool.name} className={cn('mcp-tool', on && 'chosen')}>
                    <div className="row">
                      <label className="grow check-item" title={tool.name}>
                        <input
                          type="checkbox"
                          aria-label={'授权 ' + tool.name}
                          checked={on}
                          onChange={e => toggle(e.target.checked)}
                        />
                        <span className="ellipsis">{tool.name}</span>
                      </label>
                      {on && suggested && (!rule || reader) ? (
                        <Select
                          aria-label={tool.name + ' 权限'}
                          value={reader ? 'reader' : 'tool'}
                          onChange={e =>
                            e.target.value === 'reader'
                              ? apply({ tools: without, reader: suggested })
                              : apply({ tools: [...without, tool.name], reader: undefined })
                          }
                        >
                          <option value="reader">本轮链接</option>
                          <option value="tool">完整调用</option>
                        </Select>
                      ) : (
                        <small>
                          {on ? '完整调用' : tool.readOnly ? '标注只读' : suggested ? '可读取链接' : '工具'}
                        </small>
                      )}
                    </div>
                    {reader && rule && (
                      <RuleFields value={rule} tool={tool} onChange={reader => apply({ reader })} />
                    )}
                  </div>
                )
              })}
            </div>
            {chosen && (
              <label className="mcp-alias check-item">
                沙箱内名称
                <input
                  aria-label="沙箱内 MCP 名称"
                  value={chosen.name}
                  onChange={e => apply({ name: e.target.value })}
                  maxLength={48}
                />
              </label>
            )}
            <p className="mcp-help">
              每个服务可指定一个链接读取工具，只传入当前节点的资料链接或本轮对话链接。完整调用允许 Agent
              自行填写参数，可能操作外部资源。
            </p>
          </>
        )
      )}
    </div>
  )
}

export function McpPreview({
  url,
  busy,
  wait,
  onRead,
}: {
  url: string
  busy: boolean
  wait: (v: boolean) => void
  onRead: (v: Source) => void
}) {
  const { settings } = useStudio()
  const bindings = settings.sandboxes
    .flatMap(b => b.grants ?? [])
    .filter(g => g.reader && linkValue(url, g.reader))
    .sort((a, b) => Number(!!b.reader?.domain) - Number(!!a.reader?.domain))
  const lib = useCatalog(bindings[0]?.id)
  const [draft, edit] = useState<{ key: string; rule: Reader }>()
  const [error, fail] = useState('')
  const s = lib.service
  const saved = bindings.find(g => s?.id === g.id && s?.signature === g.signature)?.reader
  const tools = lib.tools?.filter(t => t.args.length)
  const key = s?.id + '/' + s?.signature
  const rule = key === draft?.key ? draft.rule : saved
  const tool = tools?.find(t => t.name === rule?.tool)
  const ready = s && !s.issue && rule && readerSchema.safeParse(rule).success && linkValue(url, rule)
  function choose(tool?: ToolInfo) {
    const value =
      tool &&
      (saved && saved.tool === tool.name && tool.args.includes(saved.argument)
        ? saved
        : suggestedReader(tool))
    edit(value ? { key, rule: value } : undefined)
    fail('')
  }
  async function read() {
    if (!s || !rule || !ready) return
    wait(true)
    fail('')
    try {
      onRead(await api<Source>({ cmd: 'readMcp', url, server: reference(s), rule }))
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return (
    <div className="mcp-card preview-mcp">
      <ServiceMenu
        lib={lib}
        blocked={busy}
        after={list =>
          choose(
            list.find(t => t.args.length && t.name === saved?.tool) ??
              list.find(t => t.args.length && likelyReader(t)),
          )
        }
      />
      {tools?.length ? (
        <fieldset disabled={busy}>
          <label>
            读取工具
            <Select
              aria-label="读取工具"
              value={tool?.name ?? ''}
              onChange={e => choose(tools.find(t => t.name === e.target.value))}
            >
              {!tool && (
                <option value="" disabled>
                  请选择可信的读取工具
                </option>
              )}
              {tools.map(t => (
                <option key={t.name} value={t.name}>
                  {t.name}
                  {t.readOnly ? ' · 标注只读' : ''}
                </option>
              ))}
            </Select>
          </label>
          {tool && rule && (
            <RuleFields preview value={rule} tool={tool} onChange={rule => edit({ key, rule })} />
          )}
        </fieldset>
      ) : lib.tools?.length ? (
        <p>没有可用单个文本参数调用的读取工具。可以在来源应用中调整工具配置。</p>
      ) : null}
      {rule && (!lib.tools || tool) && (
        <>
          <div className="row mcp-start">
            <span className="grow ellipsis" title={rule.tool}>
              {!lib.tools ? '复用沙箱设置 · ' : ''}
              {rule.tool}（{rule.argument}）
            </span>
            <Button className="small primary" disabled={busy || lib.busy || !ready} onClick={read}>
              <FileText size={14} />
              {busy ? '正在读取…' : '读取并预览'}
            </Button>
          </div>
          <p className="mcp-help">
            <Check size={13} />
            仅向选定工具发送{rule.part === 'last' ? '路径末段 ID' : '去掉参数的网址'}
            。请确认它用于读取文档。预览不会启动模型。
          </p>
        </>
      )}
      {error && (
        <p className="red" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
