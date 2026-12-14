import { useState } from 'react'
import { unpin } from './pins'
import {
  FileText,
  FolderOpen,
  Folder,
  Plus,
  Trash2,
  Settings2,
  Check,
  Boxes,
  ArrowRight,
  Download,
  FilePlus2,
  ShieldCheck,
} from 'lucide-react'
import type { Source } from '../shared/types'
import { dingTalkId } from '../shared/dingtalk'
import { TemplatePicker } from './Templates'
import { inputDependents, stagesOf } from '../shared/workflow'
import {
  Button,
  IconButton,
  Modal,
  Markdown,
  Select,
  CopyButton,
  cn,
  useStudio,
  api,
  when,
  chars,
} from './ui'
import { Upload, total, ExtraRoots, RepositoryPath, sourceTitle } from './Intake'
export function NewFlow({ template }: { template?: string }) {
  const { open, sync, toast, templates, defaultTemplate } = useStudio()
  const [preset, choose] = useState(template || defaultTemplate)
  const initial = templates.find(t => t.id === preset)
  const [data, set] = useState({
    name: '',
    goal: '',
    repositories: [] as string[],
    root: '',
  })
  const [editing, pending] = useState(false)
  const [files, update] = useState<Source[]>([])
  const [busy, wait] = useState(false)
  const close = () => open(null)
  async function folder() {
    const root = await api<string | null>({ cmd: 'pick', kind: 'folder' })
    if (root)
      set({
        ...data,
        root,
        name:
          data.name ||
          root
            .split(/[\\/]+/)
            .at(-1)
            ?.slice(0, 90) ||
          '',
      })
  }
  async function create() {
    wait(true)
    try {
      const id = await api<string>({
        cmd: 'new',
        data: { ...data, root: data.root.trim(), repositories: data.repositories.map(v => v.trim()) },
        materials: files,
        template: preset,
      })
      await sync(id, true)
      toast('已从「' + (initial?.name ?? '模板') + '」创建需求。可以直接编辑画布。')
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title="新建需求"
      size="new-demand"
      icon={Plus}
      sub="选择工程和流程编排，导入这次需求的资料。"
      onClose={close}
      footer={
        <>
          <span className="grow" />
          <Button onClick={close}>取消</Button>
          <Button
            className="primary"
            onClick={create}
            disabled={
              busy ||
              editing ||
              !data.name.trim() ||
              !data.root.trim() ||
              data.repositories.some(r => !r.trim())
            }
          >
            创建需求
            <ArrowRight size={15} />
          </Button>
        </>
      }
    >
      <div className="form">
        <TemplatePicker value={preset} change={t => choose(t.id)} />
        <div className="intake-columns">
          <div className="form">
            <div className="field">
              <label htmlFor="project-root">
                主项目目录 <small>研读与实施</small>
              </label>
              <div className="row">
                <RepositoryPath
                  id="project-root"
                  value={data.root}
                  onChange={e => set({ ...data, root: e.target.value })}
                  placeholder="选择本机上的可信代码目录"
                />
                <Button onClick={folder}>
                  <FolderOpen size={15} />
                  选择目录
                </Button>
              </div>
              <ExtraRoots paths={data.repositories} update={repositories => set({ ...data, repositories })} />
            </div>
            <label>
              需求名称
              <input
                autoFocus
                maxLength={90}
                value={data.name}
                onChange={e => set({ ...data, name: e.target.value })}
                placeholder="例如，报销单多级审批"
              />
            </label>
            <label>
              需求目标 <small>可选</small>
              <textarea
                rows={3}
                maxLength={150000}
                value={data.goal}
                onChange={e => set({ ...data, goal: e.target.value })}
                placeholder="希望为谁解决什么问题？哪些行为必须保持不变？"
              />
            </label>
          </div>
          <Upload files={files} set={update} pending={pending} />
        </div>
        <div className="probe-result gray">
          <ShieldCheck size={16} />
          <div className="grow">创建后可在节点分配 Bot。运行时才会调用模型，开发写入需单独授权。</div>
        </div>
      </div>
    </Modal>
  )
}
export function Projects() {
  const { open, flow: w, summaries, sync } = useStudio()
  const [q, set] = useState('')
  const list = summaries.filter(s => (s.name + s.root).toLowerCase().includes(q.toLowerCase()))
  return (
    <Modal
      title="切换需求"
      icon={Boxes}
      onClose={() => open(null)}
      footer={
        <>
          <span className="grow" />
          <Button className="primary" onClick={() => open({ name: 'new' })}>
            <Plus size={15} />
            新建需求
          </Button>
        </>
      }
    >
      <div className="form">
        <input placeholder="按名称或目录查找" value={q} onChange={e => set(e.target.value)} />
        <div>
          {list.map(s => (
            <div className={cn('item-line', s.id === w.id && 'current')} key={s.id}>
              <button onClick={() => sync(s.id, true)}>
                <span className="glyph blue">
                  <Folder size={17} />
                </span>
                <span className="item-name">
                  <b className="ellipsis">{s.name}</b>
                  <small className="ellipsis">
                    {s.root} · {when(s.updated)}
                  </small>
                </span>
                {s.running > 0 && <span className="badge blue">{s.running} 运行中</span>}
                <small>
                  {s.done} / {s.total}
                </small>
                {s.id === w.id && <Check size={16} />}
              </button>
              {s.id === w.id && (
                <IconButton title="当前流程设置" onClick={() => open({ name: 'project' })}>
                  <Settings2 />
                </IconButton>
              )}
            </div>
          ))}
          {!list.length && <p className="hint">没有找到工作流</p>}
        </div>
      </div>
    </Modal>
  )
}
export function Project() {
  const { flow: w, act, sync, summaries, confirm, open, exportDoc, toast, home } = useStudio()
  const [data, set] = useState({
    name: w.name,
    goal: w.goal,
    repositories: w.repositories ?? ([] as string[]),
  })
  const close = () => open(null)
  async function save() {
    if (
      w.goal !== data.goal &&
      inputDependents(w, true).some(n => n.status !== 'idle') &&
      !(await confirm({
        title: '更新需求目标？',
        body: '项目目标会传给每个节点。已有进展的节点将需要重新执行，保留对话与历史版本。',
        ok: '更新目标',
      }))
    )
      return
    const directories = data.repositories.map(p => p.trim())
    if (
      JSON.stringify(directories) !== JSON.stringify(w.repositories ?? []) &&
      w.steps.some(n => n.status !== 'idle') &&
      !(await confirm({
        title: '更新研读仓库？',
        body: '保留已有仓库的阅读记录。汇总仓库结论的节点及其下游需要重新确认。',
        ok: '更新仓库',
      }))
    )
      return
    await act({ type: 'project', ...data, repositories: directories })
    close()
    toast('已保存工作流')
  }
  async function erase() {
    if (
      !(await confirm({
        title: '从本机删除「' + w.name + '」？',
        body: '这会永久删除本工作流的资料快照、消息、产出与运行记录。项目原文件及已导出的文档不受影响。',
        ok: '删除工作流',
        danger: true,
      }))
    )
      return
    await api({ cmd: 'delete', flow: w.id })
    unpin(w.id)
    for (const k of Object.keys(localStorage)) if (k.includes('/' + w.id + '/')) localStorage.removeItem(k)
    await sync(summaries.find(s => s.id !== w.id)?.id, true)
    home()
    toast('需求已移除')
  }
  return (
    <Modal
      title="流程设置"
      icon={Settings2}
      onClose={close}
      footer={
        <>
          <Button
            className="subtle danger-link"
            disabled={w.steps.some(n => n.status === 'running')}
            onClick={erase}
          >
            <Trash2 size={14} />
            删除工作流
          </Button>
          <span className="grow" />
          <Button onClick={close}>取消</Button>
          <Button
            className="primary"
            disabled={!data.name.trim() || data.repositories.some(r => !r.trim())}
            onClick={save}
          >
            保存
          </Button>
        </>
      }
    >
      <div className="form">
        <label>
          需求名称
          <input maxLength={90} value={data.name} onChange={e => set({ ...data, name: e.target.value })} />
        </label>
        <label>
          目标
          <textarea
            value={data.goal}
            maxLength={150000}
            onChange={e => set({ ...data, goal: e.target.value })}
          />
        </label>

        <div className="field">
          <b>项目目录</b>
          <div className="row">
            <code className="grow path">{w.root}</code>
            <IconButton
              title="打开项目目录"
              onClick={() => api({ cmd: 'open', what: 'project', flow: w.id })}
            >
              <FolderOpen />
            </IconButton>
          </div>
        </div>
        <ExtraRoots paths={data.repositories} update={repositories => set({ ...data, repositories })} />
        <div className="row">
          <ShieldCheck size={16} />
          <span className="grow">
            {w.writeAllowed ? '已授权本次应用运行期间写入' : '开发节点尚未授权写入'}
          </span>
          {w.writeAllowed && (
            <Button
              className="small"
              disabled={w.steps.some(s => s.status === 'running')}
              onClick={() => act({ type: 'write', allow: false })}
            >
              撤销授权
            </Button>
          )}
        </div>
        <hr />
        <div className="row">
          <Button onClick={() => exportDoc()}>
            <Download size={14} />
            导出交付文档
          </Button>
          <Button onClick={() => exportDoc(undefined, true)}>导出完整记录</Button>
        </div>
      </div>
    </Modal>
  )
}
export function AddMaterial({ initial }: { initial?: number }) {
  const [scope, choose] = useState<number | undefined>(initial)
  const { flow: w, act, open, confirm, toast } = useStudio()
  const [editing, pending] = useState(false)
  const [files, set] = useState<Source[]>([])
  const [content, type] = useState('')
  const [name, label] = useState('')
  const close = () => open(null)
  const items = content.trim()
    ? [...files, { name: name.trim() || '需求摘录 ' + (w.materials.length + 1), content: content.trim() }]
    : files
  const size = total(items) + total(w.materials)
  const impacted = inputDependents(w, false, scope).filter(s => s.status !== 'idle').length
  async function save() {
    if (
      impacted &&
      !(await confirm({
        title: '更新资料并重新执行？',
        body: '将使 ' + impacted + ' 个已有进展的相关节点需要重新执行。历史记录和工程文件会保留。',
        ok: '更新资料',
      }))
    )
      return
    await act({ type: 'materials', items, phase: scope })
    close()
    toast('已导入 ' + items.length + ' 份资料')
  }
  return (
    <Modal
      title="添加需求资料"
      icon={FilePlus2}
      onClose={close}
      footer={
        <>
          <small className={cn('grow', size > 420000 && 'red')}>{size.toLocaleString()} / 420,000 字符</small>
          <Button onClick={close}>取消</Button>
          <Button className="primary" disabled={editing || !items.length || size > 420000} onClick={save}>
            添加资料{items.length ? ' (' + items.length + ')' : ''}
          </Button>
        </>
      }
    >
      <div className="form">
        <label>
          资料范围
          <Select
            aria-label="资料范围"
            value={scope ?? ''}
            onChange={e => choose(e.target.value === '' ? undefined : Number(e.target.value))}
          >
            <option value="">全流程 · 供读取全局资料的节点使用</option>
            {stagesOf(w).map((n, i) => (
              <option key={i} value={i}>
                仅限阶段 · {n}
              </option>
            ))}
          </Select>
        </label>
        <Upload files={files} set={set} pending={pending} paste={false} />
        <hr />
        <label>
          或粘贴文字
          <input
            maxLength={90}
            value={name}
            onChange={e => label(e.target.value)}
            placeholder="资料标题（可选）"
          />
        </label>
        <textarea
          rows={8}
          maxLength={150000}
          value={content}
          onChange={e => type(e.target.value)}
          placeholder="在这里粘贴文档内容、讨论摘录或验收标准…"
        />
      </div>
    </Modal>
  )
}
export function Article({ id }: { id?: string }) {
  const { flow: w, open, act, toast, confirm } = useStudio()
  const doc = w.materials.find(m => m.id === id)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [preview, show] = useState<{ id: string; url: string; content: string }>()
  const ding = !!doc && !doc.from && doc.sourceType === 'link' && !!dingTalkId(doc.url)
  const body = ding && preview?.id === doc?.id && preview?.url === doc?.url ? preview?.content : undefined
  const close = () => open(null)
  async function read() {
    if (busy || !ding || !doc?.url) return
    wait(true)
    fail('')
    try {
      const result = await api<Source>({ cmd: 'readDingTalk', url: doc.url })
      show({ id: doc.id, url: doc.url, content: result.content })
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  async function save() {
    if (busy || !body || !doc?.url) return
    const affected = inputDependents(w, false, doc.phase)
    if (affected.some(s => s.status === 'running')) {
      fail('关联节点正在运行，请等待完成或手动停止后再保存。')
      return
    }
    const count = affected.filter(s => s.status !== 'idle').length
    if (
      count &&
      !(await confirm({
        title: '保存钉钉正文？',
        body: '将更新这份资料，' + count + ' 个已有进展的相关节点需要重新执行。保留原链接、历史和工程文件。',
        ok: '确认保存',
      }))
    )
      return
    wait(true)
    try {
      await act({ type: 'attachDingTalk', id: doc.id, url: doc.url, content: body })
      close()
      toast('已保存钉钉正文，可以重新运行研读节点')
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title={doc?.name || '需求资料'}
      size="large article"
      icon={FileText}
      onClose={close}
      footer={
        ding && (
          <>
            <span className="grow hint">
              {body
                ? chars(body) + ' · 尚未保存'
                : busy
                  ? '正在通过钉钉 MCP 读取…'
                  : '仅保存链接，未读取正文'}
            </span>
            <Button onClick={close}>{body ? '放弃预览' : '关闭'}</Button>
            {body ? (
              <Button className="primary" disabled={busy} onClick={save}>
                保存正文
              </Button>
            ) : (
              <Button className="primary" disabled={busy} onClick={read}>
                {busy ? '正在读取…' : '用钉钉 MCP 读取正文'}
              </Button>
            )}
          </>
        )
      }
      sub={
        doc
          ? (doc.phase === undefined ? '全流程' : stagesOf(w)[doc.phase]) +
            ' · ' +
            when(doc.at) +
            ' · ' +
            (ding ? '钉钉文档' : chars(doc.content))
          : ''
      }
    >
      {doc?.url && (
        <div className="decision">
          <div className="grow">
            <b>{body ? '钉钉正文 · 预览中' : busy && ding ? '正在读取钉钉文档…' : sourceTitle(doc)}</b>
            <p className="path">{doc.url}</p>
          </div>
          <CopyButton text={doc.url} />
        </div>
      )}
      {doc?.from && (
        <div className="decision">
          <FileText size={17} />
          <div>
            <b>交付自「{doc.from.flowName}」</b>
            <p>
              {doc.from.stage} / {doc.from.title} · v{doc.from.version} · {when(doc.from.at)} 的快照
            </p>
          </div>
        </div>
      )}
      {ding && (
        <div className="ding-summary">
          <ShieldCheck size={16} />
          <p>
            {body
              ? '仅供预览。保存后，接收这份资料的节点将使用当前正文，后续无需访问钉钉。'
              : '通过本机 Codex 中的 dingtalk-doc 只读预览。读取不会启动模型，保存前不会改变需求。也可以给节点选择开启钉钉文档的 Codex 沙箱，在运行时读取。'}
          </p>
        </div>
      )}
      {error && (
        <div role="alert" className="warning-block">
          {error}
        </div>
      )}
      {doc && (!ding || body) && (
        <div className="trace-block">
          {body || (doc.sourceType === 'web' && dingTalkId(doc.url)) ? (
            <div className="ding-article">
              <Markdown text={body ?? doc.content} document />
            </div>
          ) : (
            <pre>{doc.content}</pre>
          )}
          <CopyButton text={body ?? doc.content} />
        </div>
      )}
    </Modal>
  )
}
