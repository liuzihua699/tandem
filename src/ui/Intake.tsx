import { useState } from 'react'
import {
  FileUp,
  FileText,
  Link2,
  Plus,
  X,
  FolderOpen,
  ClipboardPaste,
  GitBranch,
  ArrowDownToLine,
} from 'lucide-react'
import { McpPreview } from './Mcp'
import { webUrl, type Source } from '../shared/types'
import { Button, IconButton, api, chars, useStudio, cn } from './ui'

export const total = (docs: Source[]) => docs.reduce((sum, item) => sum + item.content.length, 0)
export function sourceTitle(m: Pick<Source, 'sourceType' | 'url'>) {
  return m.sourceType === 'link'
    ? '仅链接 · 未读取正文'
    : m.sourceType === 'web'
      ? '网页快照'
      : m.sourceType === 'paste'
        ? '粘贴正文'
        : '文件'
}
export function Upload({
  files,
  set,
  pending,
  paste = true,
}: {
  files: Source[]
  set: (files: Source[]) => void
  pending: (v: boolean) => void
  paste?: boolean
}) {
  const { toast } = useStudio()
  const [busy, wait] = useState(false)
  const [mode, change] = useState<'web' | 'paste'>()
  const [url, link] = useState('')
  const [name, label] = useState('')
  const [content, write] = useState('')
  const [snapshot, preview] = useState<Source>()
  const [error, fail] = useState('')
  const parsed = webUrl.safeParse(url)
  const [useMcp, toggleMcp] = useState(false)
  const valid = mode === 'paste' ? !!content.trim() : parsed.success
  function close() {
    change(undefined)
    toggleMcp(false)
    link('')
    label('')
    write('')
    preview(undefined)
    fail('')
    pending(false)
  }
  function add(list: Source[]) {
    const next = [...files, ...list].filter(
      (m, i, arr) =>
        arr.findIndex(f => f.content === m.content && f.name === m.name && f.url === m.url) === i,
    )
    if (total(next) > 420000 || next.length > 100) {
      toast('一次最多导入 100 份资料，共 42 万字符。', true)
      return
    }
    if (next.length === files.length) {
      toast('这份资料已在列表中。', true)
      return
    }
    set(next)
    close()
  }
  async function choose() {
    wait(true)
    pending(true)
    try {
      const docs = await api<Source[] | null>({ cmd: 'pick', kind: 'documents' })
      if (docs?.length) add(docs)
    } finally {
      wait(false)
      pending(false)
    }
  }
  async function read() {
    if (!parsed.success) return
    wait(true)
    fail('')
    try {
      const page = await api<Source>({ cmd: 'readUrl', url: parsed.data })
      preview(page)
      write(page.content)
      if (!name.trim()) label(page.name)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  function attach() {
    const address = mode === 'web' && parsed.success ? parsed.data : undefined
    const text = content.trim()
    const sourceType = text ? (snapshot && text === snapshot.content ? 'web' : 'paste') : 'link'
    add([
      {
        name:
          name.trim() ||
          (address ? new URL(address).hostname.slice(0, 90) : '需求摘录 ' + (files.length + 1)),
        url: address,
        sourceType,
        content: text || address!,
      },
    ])
  }
  return (
    <div className="field intake">
      <div className="row intake-actions">
        <b className="grow">需求资料 {files.length > 0 ? '· ' + files.length : ''}</b>
        <Button
          className="small"
          disabled={busy || !!mode}
          onClick={() => {
            change('web')
            pending(true)
          }}
        >
          <Link2 size={14} />
          添加网址
        </Button>
        {paste && (
          <Button
            className="small"
            disabled={busy || !!mode}
            onClick={() => {
              change('paste')
              pending(true)
            }}
          >
            <ClipboardPaste size={14} />
            粘贴正文
          </Button>
        )}
        <Button className="small" disabled={busy || !!mode} onClick={choose}>
          <FileUp size={14} />
          {busy && !mode ? '正在读取' : '从文件导入'}
        </Button>
      </div>
      {mode && (
        <div className="intake-details">
          {mode === 'web' && (
            <>
              <div className="row">
                <input
                  className="grow"
                  aria-label="资料网址"
                  autoFocus
                  maxLength={4096}
                  disabled={busy}
                  value={url}
                  onChange={e => {
                    link(e.target.value)
                    if (snapshot) {
                      write('')
                      label('')
                      preview(undefined)
                    }
                    fail('')
                  }}
                  placeholder="https://…"
                />
                <Button disabled={!valid || busy} onClick={read}>
                  <ArrowDownToLine size={14} />
                  {busy && !useMcp ? '读取中…' : '读取正文'}
                </Button>
                <Button
                  className={useMcp ? 'soft' : ''}
                  disabled={!valid || busy}
                  aria-expanded={useMcp}
                  onClick={() => {
                    toggleMcp(!useMcp)
                    fail('')
                  }}
                >
                  用 MCP 读取
                </Button>
              </div>
              {!!url && !valid && <small className="red">请填写完整的 http:// 或 https:// 地址</small>}
              {error && <small className="red">{error}</small>}
              {useMcp && parsed.success ? (
                <McpPreview
                  key={parsed.data}
                  url={parsed.data}
                  busy={busy}
                  wait={wait}
                  onRead={page => {
                    preview(page)
                    write(page.content)
                    if (!name.trim()) label(page.name)
                    toggleMcp(false)
                  }}
                />
              ) : (
                <p className="hint">
                  公开网页可用「读取正文」。需登录的文档请用 MCP
                  读取、粘贴正文或只添加链接。请勿在网址中包含凭据。
                </p>
              )}
            </>
          )}
          <input
            autoFocus={mode === 'paste'}
            maxLength={90}
            aria-label="资料名称"
            placeholder="资料名称（可选）"
            value={name}
            onChange={e => label(e.target.value)}
            disabled={busy}
          />
          <textarea
            rows={snapshot || mode === 'paste' ? 5 : 2}
            aria-label="资料正文"
            maxLength={150000}
            placeholder={mode === 'web' ? '可粘贴正文，留空将仅保存链接' : '粘贴需求内容、讨论摘录或验收条件'}
            value={content}
            onChange={e => write(e.target.value)}
            disabled={busy}
          />
          <div className="row">
            <small className="grow">{content ? chars(content) : mode === 'web' ? '未读取正文' : ''}</small>
            <Button className="small" disabled={busy} onClick={close}>
              取消添加
            </Button>
            <Button className="primary small" onClick={attach} disabled={!valid || busy}>
              {content.trim() || mode === 'paste' ? '加入资料' : '仅添加链接'}
            </Button>
          </div>
        </div>
      )}
      {!!files.length && (
        <div className="file-set">
          {files.map((m, i) => (
            <div className="row" key={i}>
              {m.url ? <Link2 size={15} /> : <FileText size={15} />}
              <span className="grow ellipsis" title={m.url || m.name}>
                {m.name}
              </span>
              <small>
                {sourceTitle(m)}
                {m.sourceType !== 'link' && ' · ' + chars(m.content)}
              </small>
              <IconButton title="移除" disabled={busy} onClick={() => set(files.filter((_, j) => j !== i))}>
                <X />
              </IconButton>
            </div>
          ))}
        </div>
      )}
      {!mode && (
        <p className="hint">
          支持链接、Markdown、TXT、DOCX、文本型 PDF、CSV 等。单份 15 万字符，合计 42 万字符。
        </p>
      )}
    </div>
  )
}

// Preserve the original path for editing, while keeping the repository name visible
// when several working directories share a long parent path.
export function RepositoryPath({
  value,
  ...props
}: Omit<React.ComponentProps<'input'>, 'value'> & { value: string }) {
  const trimmed = value.trimEnd().replace(/[\\/]+$/, '')
  const start = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/')) + 1
  return (
    <div className="repository-path grow">
      <input {...props} value={value} title={value || props.placeholder} />
      {start > 0 && (
        <span className="repository-path-display" aria-hidden="true">
          <span className="ellipsis">{trimmed.slice(0, start)}</span>
          <strong className="ellipsis">{trimmed.slice(start)}</strong>
        </span>
      )}
    </div>
  )
}

export function ExtraRoots({ paths, update }: { paths: string[]; update: (v: string[]) => void }) {
  function set(i: number, value: string) {
    update(paths.map((p, j) => (j === i ? value : p)))
  }
  return (
    <div className={cn('extra-roots', !!paths.length && 'filled')}>
      {paths.map((path, i) => (
        <div className="row" key={i}>
          <GitBranch size={14} />
          <RepositoryPath
            aria-label={'附加仓库 ' + (i + 1)}
            autoFocus={!path}
            placeholder="输入其他本地仓库的绝对路径"
            value={path}
            onChange={e => set(i, e.target.value)}
          />
          <IconButton
            title={'选择附加仓库 ' + (i + 1)}
            onClick={async () => {
              const dir = await api<string | null>({ cmd: 'pick', kind: 'folder' })
              if (dir) set(i, dir)
            }}
          >
            <FolderOpen />
          </IconButton>
          <IconButton
            title={'移除附加仓库 ' + (i + 1)}
            onClick={() => update(paths.filter((_, j) => i !== j))}
          >
            <X />
          </IconButton>
        </div>
      ))}
      <div className="row">
        <button
          type="button"
          className="text-action"
          disabled={paths.length >= 15}
          onClick={() => update([...paths, ''])}
        >
          <Plus size={14} />
          添加代码仓库
        </button>
        <small className="grow">
          {paths.length ? '每个仓库独立研读，结果汇入需求对齐。' : '可选，额外仓库仅供研读'}
        </small>
      </div>
    </div>
  )
}
