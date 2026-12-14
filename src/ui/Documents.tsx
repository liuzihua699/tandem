import { useState } from 'react'
import { Check, FileText, Files, Plus, X, Download, SlidersHorizontal } from 'lucide-react'
import { type DocumentSpec, type Workflow, type Step } from '../shared/types'
import { canSplitDocuments, documentNodes, node, output, branch, upstream } from '../shared/workflow'
import { Modal, Button, IconButton, api, useStudio, cn, Markdown, Dependency } from './ui'

import { options, suggestedDocuments } from '../shared/documents'
function suggestions(w: Workflow, id?: string) {
  if (!id) return []
  const n = node(w, id)
  return suggestedDocuments(
    [...upstream(w, n, true), n]
      .filter(s => ['ask', 'challenge'].includes(s.kind))
      .map(output)
      .join('\n'),
  )
}
export function DocumentPicker({ confirmId }: { confirmId?: string }) {
  const { flow: w, selected, act, open, advance, confirm, toast } = useStudio()
  const old = documentNodes(w).map(d => d.document!)
  const suggested = suggestions(w, confirmId)
  const choices = [...options, ...suggested.filter(o => !options.includes(o))]
  const [list, set] = useState<DocumentSpec[]>(old.length ? old : suggested)
  const [busy, wait] = useState(false)
  const [name, label] = useState('')
  const duplicate = (v: string) =>
    [...list, ...choices].some(d => d.name.toLowerCase() === v.toLowerCase()) ||
    v.toLowerCase() === 'spec' ||
    v === '编写 Spec'
  const close = () => open(null)
  const remove = (key: string) => set(list.filter(x => x.name !== key))
  const changed = JSON.stringify(old) !== JSON.stringify(list)
  const count = branch(w, 'sign').filter(s => s.status !== 'idle').length
  const disabled =
    busy || !!name.trim() || w.steps.some(s => s.status === 'running') || (!confirmId && !changed)
  async function save() {
    if (
      changed &&
      count > 0 &&
      !(await confirm({
        title: '更新需求文档清单？',
        body: '保留未改动的文档和相关历史。已签署文档及后续 ' + count + ' 个节点会需要重新确认。',
        ok: '更新清单',
      }))
    )
      return
    wait(true)
    try {
      const next = await act(
        confirmId
          ? { type: 'approve', id: confirmId, documents: list }
          : { type: 'documents', documents: list },
      )
      close()
      if (confirmId) advance(next, confirmId)
      else if (!next.steps.some(n => n.id === selected.id)) advance(next, 'spec', 'spec')
      toast('已确定 ' + (list.length + 1) + ' 份需求文档')
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title={confirmId ? '确认需求与交付文档' : '调整文档清单'}
      icon={Files}
      sub="先编写主 Spec。确认草稿后，各份补充文档可以并行编写，最后一起签署。"
      onClose={close}
      footer={
        <>
          <small className="grow">
            共 {1 + list.length} 份 · {list.length ? list.length + ' 个附加节点' : '仅编写主 Spec'}
          </small>
          <Button onClick={close}>取消</Button>
          <Button className="primary" disabled={disabled} onClick={save}>
            <Check size={15} />
            {confirmId ? '确认并进入需求拆分' : '更新文档清单'}
          </Button>
        </>
      }
    >
      <div className="doc-picker">
        <div className="doc-base">
          <FileText size={19} />
          <div className="grow">
            <b>主 Spec</b>
            <p>范围、业务规则、异常场景和可验证的验收条件</p>
          </div>
          <small>基础文档</small>
        </div>
        <div>
          <h4>这次还需要哪些文档？</h4>
          <div className="doc-options">
            {choices.map(o => {
              const checked = list.some(d => d.name === o.name)
              return (
                <label key={o.name} className={cn('doc-option', checked && 'chosen')}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => (checked ? remove(o.name) : set([...list, o]))}
                    disabled={!checked && list.length >= 15}
                  />
                  <span>{o.name}</span>
                  {suggested.includes(o) && <small>AI 建议</small>}
                </label>
              )
            })}
          </div>
        </div>
        {list.map((d, i) => (
          <div key={d.name} className="doc-brief">
            <div className="row">
              <b className="grow">{d.name}</b>
              <IconButton title={'移除' + d.name} onClick={() => remove(d.name)}>
                <X size={15} />
              </IconButton>
            </div>
            <textarea
              rows={2}
              aria-label={d.name + '要求'}
              value={d.brief}
              maxLength={2400}
              placeholder="说明要交付的内容与验收要求"
              onChange={e => set(list.map((x, j) => (i === j ? { ...x, brief: e.target.value } : x)))}
            />
          </div>
        ))}
        <div>
          <div className="row">
            <input
              aria-label="自定义文档名称"
              className="grow"
              placeholder="自定义文档，例如联调手册"
              value={name}
              onChange={e => label(e.target.value)}
              maxLength={54}
            />
            <Button
              disabled={!name.trim() || duplicate(name.trim()) || list.length >= 15}
              onClick={() => {
                set([...list, { name: name.trim(), brief: '' }])
                label('')
              }}
            >
              <Plus size={15} />
              添加文档
            </Button>
          </div>
          {name.trim() && (
            <p className="hint">
              {duplicate(name.trim()) ? '文档已存在或可在上方选择' : '点击「添加文档」加入清单，或清空输入。'}
            </p>
          )}
        </div>
        {w.steps.some(n => n.status === 'running') && <p className="hint">请等待当前运行结束再调整清单。</p>}
      </div>
    </Modal>
  )
}

export function BundleButton() {
  const { flow: w, toast } = useStudio()
  if (!w.signed || w.steps.find(n => n.kind === 'sign')?.status !== 'done') return null
  return (
    <Button
      className="small"
      onClick={async () => {
        if (await api({ cmd: 'exportDocuments', flow: w.id })) toast('已导出签署文档 ZIP')
      }}
    >
      <Download size={14} />
      导出签署文档 ZIP
    </Button>
  )
}
export function DocumentLedger() {
  const { flow: w, select } = useStudio()
  const docs = documentNodes(w)
  if (!docs.length || !canSplitDocuments(w)) return null
  const list = [node(w, 'spec'), ...docs]
  const signed = w.signed && node(w, 'sign').status === 'done'
  return (
    <section className="documents-bar document-ledger">
      <div className="row">
        <Files size={16} />
        <b className="grow">
          需求文档 ·{' '}
          {signed
            ? '已签署 ' + list.length + ' 份'
            : '已确认 ' + list.filter(n => n.status === 'done').length + ' / ' + list.length}
        </b>
        <BundleButton />
      </div>
      <div className="document-links">
        {list.map(n => (
          <button
            key={n.id}
            title={'打开' + (n.document?.name || '主 Spec')}
            onClick={() => select(n.id, n.revisions.length ? 'output' : 'chat')}
          >
            <FileText size={14} />
            <span className="grow ellipsis">{n.document?.name || '主 Spec'}</span>
            <small>
              {n.stale
                ? '待更新'
                : n.status === 'running'
                  ? '编写中'
                  : n.revisions.length
                    ? 'v' + n.revisions.length
                    : '未起草'}
            </small>
            {n.status === 'done' && <Check size={13} />}
          </button>
        ))}
      </div>
    </section>
  )
}
export function DocumentsBar({ step: s }: { step: Step }) {
  const { flow: w, open } = useStudio()
  if (!canSplitDocuments(w) || !['spec', 'document', 'sign', 'challenge', 'plan'].includes(s.kind))
    return null
  const docs = documentNodes(w)
  return (
    <div className="documents-bar">
      <div className="row">
        <Files size={15} />
        <b className="grow">需求文档 · {docs.length + 1}</b>
        <button className="text-action" onClick={() => open({ name: 'documents' })}>
          <SlidersHorizontal size={13} />
          文档清单
        </button>
      </div>
      <p>{['Spec', ...docs.map(n => n.document!.name)].join('、')}</p>
      <BundleButton />
    </div>
  )
}
export function ReviewBundle({ spec }: { spec: Step }) {
  const { flow: w } = useStudio()
  const docs = documentNodes(w)
  if (!docs.length) return <Markdown text={output(spec)} />
  return (
    <div className="review-docs">
      {[spec, ...docs].map(n => (
        <details key={n.id} open={n.id === spec.id}>
          <summary>
            {n.document?.name || '主 Spec'} · v{n.revisions.length}
          </summary>
          <Markdown text={output(n)} />
          <Dependency id={n.id} />
        </details>
      ))}
    </div>
  )
}
