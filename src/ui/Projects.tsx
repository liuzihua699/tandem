import { useState } from 'react'
import { unpin } from './pins'
import {
  FileText,
  FolderOpen,
  Folder,
  Plus,
  Trash2,
  FileUp,
  Settings2,
  X,
  Check,
  Boxes,
  ArrowRight,
  Download,
  FlaskConical,
  GitFork,
  FilePlus2,
  ShieldCheck,
} from 'lucide-react'
import type { Agent } from '../shared/types'
import { TemplatePicker } from './Templates'
import { inputDependents, stagesOf } from '../shared/workflow'
import { Button, IconButton, Modal, Select, CopyButton, cn, useStudio, api, when, chars } from './ui'
import { AgentPick } from './Settings'

type Source = { name: string; content: string }
const total = (docs: Source[]) => docs.reduce((sum, item) => sum + item.content.length, 0)
function Upload({ files, set }: { files: Source[]; set: (files: Source[]) => void }) {
  const { toast } = useStudio()
  const [busy, wait] = useState(false)
  async function choose() {
    wait(true)
    try {
      const list = await api<Source[] | null>({ cmd: 'pick', kind: 'documents' })
      if (!list?.length) return
      const next = [...files, ...list].filter(
        (m, i, arr) => arr.findIndex(f => f.content === m.content && f.name === m.name) === i,
      )
      if (total(next) > 420000 || next.length > 100) {
        toast('一次最多导入 100 份文件，共 42 万字符。', true)
        return
      }
      set(next)
    } finally {
      wait(false)
    }
  }
  return (
    <div className="field">
      <div className="row">
        <b className="grow">需求资料 {files.length > 0 ? '· ' + files.length : ''}</b>
        <Button className="small" disabled={busy} onClick={choose}>
          <FileUp size={14} />
          {busy ? '正在读取' : '从文件导入'}
        </Button>
      </div>
      {!!files.length && (
        <div className="file-set">
          {files.map((m, i) => (
            <div className="row" key={i}>
              <FileText size={15} />
              <span className="grow ellipsis">{m.name}</span>
              <small>{chars(m.content)}</small>
              <IconButton title="移除" onClick={() => set(files.filter((_, j) => i !== j))}>
                <X />
              </IconButton>
            </div>
          ))}
        </div>
      )}
      <p className="hint">
        支持多选 Markdown、TXT、DOCX、文本型 PDF、CSV 等。单份最多 15 万字符，总计 42 万字符。
      </p>
    </div>
  )
}
function ParallelExample({ disabled = false }: { disabled?: boolean }) {
  const { sync, toast } = useStudio()
  const [busy, setBusy] = useState(false)
  return (
    <Button
      className="subtle"
      disabled={busy || disabled}
      title="从已签署的示例 Spec 开始，在本地模拟接口和表结构并行开发，不会修改文件"
      onClick={async () => {
        setBusy(true)
        try {
          await sync(await api<string>({ cmd: 'example', scenario: 'parallel' }), true)
          toast('已从示例 Spec 拆出 3 项任务。点击「运行流程」模拟并行实施与审查退回。')
        } finally {
          setBusy(false)
        }
      }}
    >
      <GitFork size={15} />
      并行交付演练
    </Button>
  )
}
export function NewFlow({ agent, template }: { agent?: Agent; template?: string }) {
  const { open, settings, sync, toast, templates, defaultTemplate, probes } = useStudio()
  const [preset, choose] = useState(template || defaultTemplate)
  const initial = templates.find(t => t.id === preset)
  const [data, set] = useState({
    name: '',
    goal: '',
    agent: agent || initial?.agent || settings.defaultAgent,
    root: '',
  })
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
        data: { ...data, root: data.root.trim() },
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
      icon={Plus}
      sub="选择工程和流程编排，导入这次需求的资料。"
      onClose={close}
      footer={
        <>
          <Button
            className="subtle"
            disabled={busy || !!files.length || !!data.root.trim() || !!data.goal.trim()}
            title="用所选模板创建本地演练草稿，无需项目目录"
            onClick={async () => {
              const id = await api<string>({
                cmd: 'draft',
                template: preset,
                name: data.name.trim() || undefined,
              })
              await sync(id, true)
              toast('已进入编排草稿，演练不会调用真实模型。')
            }}
          >
            <FlaskConical size={14} />
            仅编排草稿
          </Button>
          <ParallelExample
            disabled={
              busy || !!files.length || !!data.root.trim() || !!data.name.trim() || !!data.goal.trim()
            }
          />
          <span className="grow" />
          <Button onClick={close}>取消</Button>
          <Button
            className="primary"
            onClick={create}
            disabled={busy || !data.name.trim() || !data.root.trim()}
          >
            创建需求
            <ArrowRight size={15} />
          </Button>
        </>
      }
    >
      <div className="form">
        <TemplatePicker
          value={preset}
          change={t => {
            choose(t.id)
            set({ ...data, agent: t.agent || data.agent })
          }}
        />
        <div className="field">
          <label htmlFor="project-root">项目目录</label>
          <div className="row">
            <input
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
        </div>
        <div className="field-grid">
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
            默认 Agent
            <AgentPick value={data.agent} onChange={agent => set({ ...data, agent })} />
            {probes[data.agent] && !probes[data.agent]?.ok && (
              <button
                type="button"
                className="text-action"
                onClick={() => open({ name: 'settings', tab: 'agents', agent: data.agent })}
              >
                下载与配置
              </button>
            )}
          </label>
        </div>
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
        <Upload files={files} set={update} />
        <div className="probe-result gray">
          <ShieldCheck size={16} />
          <div className="grow">
            创建后不会自动调用模型。运行时，CLI 将收到节点上下文并访问项目。
            {data.agent === 'dsh'
              ? 'DSH 需要支持 headless 读写权限预设，请先检查配置。'
              : '开发节点需另行授权写入。'}
          </div>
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
          <Button className="subtle" onClick={async () => sync(await api<string>({ cmd: 'example' }), true)}>
            <FlaskConical size={15} />
            新建演练
          </Button>
          <ParallelExample />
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
                <span className={cn('glyph', s.demo ? 'violet' : 'blue')}>
                  {s.demo ? <FlaskConical size={17} /> : <Folder size={17} />}
                </span>
                <span className="item-name">
                  <b className="ellipsis">{s.name}</b>
                  <small className="ellipsis">
                    {s.root || '本地演练'} · {when(s.updated)}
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
  const [data, set] = useState({ name: w.name, goal: w.goal, agent: w.agent })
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
    await act({ type: 'project', ...data })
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
          <Button className="primary" disabled={!data.name.trim()} onClick={save}>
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
        <label>
          默认 Agent
          <AgentPick value={data.agent} onChange={agent => set({ ...data, agent })} />
        </label>
        {w.demo ? (
          <div className="probe-result green">
            <FlaskConical size={16} />
            演练不调用真实模型。执行器配置可随模板保存，用于后续的真实工作流。
          </div>
        ) : (
          <>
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
          </>
        )}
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
          <Button className="primary" disabled={!items.length || size > 420000} onClick={save}>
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
        <Upload files={files} set={set} />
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
  const { flow: w, open } = useStudio()
  const doc = w.materials.find(m => m.id === id)
  return (
    <Modal
      title={doc?.name || '需求资料'}
      size="large article"
      icon={FileText}
      onClose={() => open(null)}
      sub={
        doc
          ? (doc.phase === undefined ? '全流程' : stagesOf(w)[doc.phase]) +
            ' · ' +
            when(doc.at) +
            ' · ' +
            chars(doc.content)
          : ''
      }
    >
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
      {doc && (
        <div className="trace-block">
          <pre>{doc.content}</pre>
          <CopyButton text={doc.content} />
        </div>
      )}
    </Modal>
  )
}
