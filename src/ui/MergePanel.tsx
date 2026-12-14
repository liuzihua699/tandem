import { useEffect, useState } from 'react'
import { FolderOpen, GitMerge, LoaderCircle, RefreshCw, ShieldCheck, Undo2 } from 'lucide-react'
import type { Workflow, MergePreview } from '../shared/types'
import { api, Button, Dependency, IconButton, Markdown, useStudio } from './ui'
import { blockers, output } from '../shared/workflow'
import { Complete } from './Inspector'
export function MergePanel() {
  const { flow: w, selected: s, open, confirm, advance, sync, toast, act, focus } = useStudio()
  const [preview, show] = useState<MergePreview>()
  const [issue, error] = useState('')
  const [attempt, set] = useState(0)
  const [busy, wait] = useState(false)
  const done = s.status === 'done'
  const ready = !done && !blockers(w, s).length
  useEffect(() => {
    if (!ready) return
    let stop = false
    error('')
    show(undefined)
    void api<MergePreview>({ cmd: 'mergePreview', flow: w.id, id: s.id }).then(
      x => {
        if (!stop) show(x)
      },
      e => {
        if (!stop) error(e.message)
      },
    )
    return () => {
      stop = true
    }
  }, [ready, attempt, w.id, s.id, s.space])
  async function rebuild() {
    if (
      !(await confirm({
        title: '基于最新主工程重做 ' + s.ticket + '？',
        body: '本任务会从头执行，并重新验证依赖它的下游。其他独立任务、已合入的文件和旧副本都保留。下次运行需重新授权写入。',
        ok: '重建此项',
      }))
    )
      return
    const next = await act({ type: 'refreshSpace', id: s.id })
    const start = next.steps.find(n => n.ticket === s.ticket && (n.kind === 'test' || n.kind === 'build'))
    if (start) focus(start.id)
    toast('已重置该任务，运行时将重新创建副本')
  }
  async function apply() {
    if (busy || !preview || preview.conflict) return
    if (
      !w.demo &&
      preview.files.length &&
      !(await confirm({
        title: '将本任务的差异合入主工程？',
        body:
          '应用已审查的 ' +
          preview.files.length +
          ' 个文件变更，可能包含删除。不会提交或暂存。任一目标文件发生冲突时整批停止。\n\n' +
          w.root,
        ok: '确认合入',
      }))
    )
      return
    wait(true)
    try {
      const next = await api<Workflow>({ cmd: 'merge', flow: w.id, id: s.id, digest: preview.digest })
      await sync()
      advance(next, s.id)
      toast(w.demo ? '已模拟合入' : '已核对 ' + preview.files.length + ' 个文件，工作区仍未提交')
    } catch (e) {
      toast((e as Error).message, true)
      set(a => a + 1)
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <div className="output-content">
        <div className="decision">
          <GitMerge size={19} />
          <div>
            <b>
              {s.ticket} · {done ? '已核对合入' : '隔离区 → 主工程'}
            </b>
            <p>
              {w.demo
                ? '本地演练不会修改工程。'
                : '核对通过审查的差异。合入只修改本地文件，后续任务和集成验证将使用合入后的版本。'}
            </p>
          </div>
        </div>
        {!w.demo && (
          <div className="row">
            <Button className="small" onClick={() => api({ cmd: 'openSpace', flow: w.id, id: s.id })}>
              <FolderOpen size={14} />
              打开隔离副本
            </Button>
            <span className="grow" />
            {ready && (
              <IconButton title="重新读取差异" disabled={busy} onClick={() => set(a => a + 1)}>
                <RefreshCw size={15} />
              </IconButton>
            )}
          </div>
        )}
        {done && <Markdown text={output(s)} />}
        {ready && s.deps.map(id => <Dependency id={id} key={id} />)}
        {ready && !issue && !preview && (
          <div className="row">
            <LoaderCircle className="spin" size={15} />
            正在核对差异和文件冲突…
          </div>
        )}
        {issue && <div className="warning-block">{issue}</div>}
        {ready && (issue || preview?.conflict) && (
          <Button className="small" disabled={busy} onClick={rebuild}>
            <RefreshCw size={14} />
            基于主工程重做此项
          </Button>
        )}
        {ready && preview && (
          <div className="form">
            {preview.conflict ? (
              <div className="warning-block">{preview.conflict}</div>
            ) : (
              <div className="row">
                <ShieldCheck size={16} />
                <b>{w.demo ? '模拟检查' : preview.files.length ? '变更检查通过' : '未发现需要合入的差异'}</b>
                <small>{preview.files.length} 个文件</small>
              </div>
            )}
            {preview.files.map(f => (
              <code className="path" key={f}>
                {f}
              </code>
            ))}
            {preview.content && <pre className="merge-patch">{preview.content}</pre>}
          </div>
        )}
      </div>
      {done ? (
        <Complete />
      ) : (
        ready && (
          <div className="bottom-actions">
            <Button disabled={busy} onClick={() => open({ name: 'feedback', id: s.id })}>
              <Undo2 size={14} />
              退回
            </Button>
            <Button
              disabled={!!issue || !preview || !!preview?.conflict || busy}
              className="primary grow"
              onClick={apply}
            >
              <GitMerge size={15} />
              {busy
                ? '正在合入'
                : w.demo
                  ? '确认模拟合入'
                  : !preview
                    ? '核对并合入'
                    : preview?.files.length
                      ? '核对并合入'
                      : '确认无需改动'}
            </Button>
          </div>
        )
      )}
    </>
  )
}
