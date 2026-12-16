import { useState, startTransition, useOptimistic } from 'react'
import {
  ClipboardCheck,
  FileText,
  Check,
  ArrowRight,
  GitFork,
  PenLine,
  Download,
  Undo2,
  Save,
  Send,
  MessageCircle,
  BookOpenCheck,
} from 'lucide-react'
import { DocumentsBar, ReviewBundle } from './Documents'
import { confirmsDocuments, documentNodes } from '../shared/workflow'
import { names } from '../shared/types'
import { checklist, latest, blockers, linkedSpec, output, needsVerdict } from '../shared/workflow'
import { parsePlan, proposal, taskIssue, strategyName, waves } from '../shared/tickets'
import {
  Button,
  CopyButton,
  IconButton,
  Empty,
  Markdown,
  Select,
  cn,
  when,
  useStudio,
  Dependency,
} from './ui'
import { Complete, useDraft } from './Inspector'

import { ReleaseList, ResolutionCard } from './Resolution'
import { revisionText, isExecution, waitingLabel } from '../shared/resolution'
export function Output() {
  const { flow: w, selected: s, open, act, changeTab, advance, exportDoc, exec, toast } = useStudio()
  const r = latest(s),
    done = s.status === 'done',
    blocked = blockers(w, s).length > 0
  const [index, setIndex] = useState(-1)
  const chosen = index === -1 ? r : s.revisions[index]
  const old = chosen?.id !== r?.id
  const [editing, setEdit] = useState(false)
  const [draft, setDraft] = useDraft('artifact/' + w.id + '/' + s.id + '/' + (r?.id || 'first'), output(s))
  const idle = !done && !blocked && s.status !== 'running'
  const manual = s.kind === 'manual'
  const meeting = s.kind === 'meeting' || manual,
    special = meeting || s.kind === 'sign' || s.kind === 'accept'
  const signed = linkedSpec(w, s)
  const checks = checklist(w)
  const outstanding = blockers(w, s)
  const [visibleChecks, toggle] = useOptimistic(
    w.checks,
    (v, { key, value }: { key: string; value: boolean }) =>
      value ? [...new Set([...v, key])] : v.filter(id => id !== key),
  )
  const count = checks.filter(c => visibleChecks.includes(c.key)).length
  function check(key: string, value: boolean) {
    startTransition(async () => {
      toggle({ key, value })
      await act({ type: 'check', key, value })
    })
  }
  async function finish() {
    if (confirmsDocuments(w, s)) return open({ name: 'documents', confirmId: s.id })
    const updated = await act({ type: 'approve', id: s.id, text: meeting ? draft : undefined })
    if (s.kind === 'accept') toast('已签收全部验收条款')
    if (s.kind !== 'accept' || updated.steps.some(n => n.deps.includes(s.id))) advance(updated, s.id)
  }
  const feedback = () => open({ name: 'feedback', id: s.id })
  const editHandler = async () => {
    if (s.kind === 'plan') return open({ name: 'plan' })
    if (editing) {
      await act({ type: 'save', id: s.id, text: draft })
      setEdit(false)
      setIndex(-1)
      toast('已保存产出版本')
    } else {
      setEdit(true)
    }
  }
  return (
    <>
      <div className={cn('output-content', s.kind === 'accept' && 'acceptance')}>
        <DocumentsBar step={s} />
        {s.stale && (
          <div className="warning-block">上游已有变化，之前的产出仅作留档。请重新执行当前节点。</div>
        )}
        {s.proofIssue && !isExecution(s) && <div className="warning-block">{s.proofIssue}</div>}
        {s.feedback && (
          <div className="warning-block">
            <b>修改意见</b>
            <p>{s.feedback}</p>
          </div>
        )}
        {idle && meeting ? (
          <div className="col stretch">
            <h3>{manual ? '人工确认' : '你的独立理解'}</h3>
            <p className="hint">
              {manual
                ? s.prompt || '查看前置节点的产出，记录你的判断和意见。'
                : '写下与产品经理讨论的目标、规则和例外。'}
            </p>
            {manual && s.deps.map(id => <Dependency key={id} id={id} />)}
            <textarea
              className="notes"
              value={draft}
              maxLength={150000}
              onChange={e => setDraft(e.target.value)}
              placeholder={
                manual
                  ? '填写确认内容或修改意见…'
                  : '产品想解决什么问题？\n\n哪些规则已经确认？\n\n还有哪些例外和争议？'
              }
            />
            <div className="row">
              <small className="grow">{draft.length} 字 · 草稿保存在本机</small>
              <Button
                className="small"
                disabled={!draft.trim()}
                onClick={async () => {
                  await act({ type: 'save', id: s.id, text: draft })
                  toast(manual ? '已保存人工记录' : '已保存会议笔记')
                }}
              >
                <Save size={14} />
                保存笔记
              </Button>
            </div>
          </div>
        ) : s.kind === 'sign' && idle ? (
          <>
            <div className="decision">
              <BookOpenCheck size={19} />
              <div>
                <b>
                  {signed
                    ? documentNodes(w).length
                      ? '请逐份核对 · 共 ' + (1 + documentNodes(w).length) + ' 份'
                      : '待签署 · Spec v' + signed.revisions.length
                    : '请确认本节点的上游产出'}
                </b>
                <p>签署后，任务拆分、开发和验收使用这里的版本。可退回单份文档修改。</p>
              </div>
            </div>
            {signed ? <ReviewBundle spec={signed} /> : s.deps.map(id => <Dependency key={id} id={id} />)}
          </>
        ) : s.kind === 'accept' && idle ? (
          <>
            <div className="decision">
              <ClipboardCheck size={19} />
              <div>
                <b>
                  已核对 {count} / {checks.length} 项
                </b>
                <p>
                  {signed
                    ? '依据 Spec v' + signed.revisions.length + ' 和上游产出验收。'
                    : '依据上游产出与目标验收。'}
                  核对真实行为后再勾选。
                </p>
              </div>
            </div>
            <div className="refs">
              {[...new Set([...(signed ? [signed.id] : []), ...s.deps])].map(id => (
                <Dependency key={id} id={id} />
              ))}
            </div>
            <ReleaseList />
            {outstanding.length > 0 && (
              <div className="warning-block">
                以下节点还需要处理，完成后才能签收。
                {outstanding.map(n => (
                  <Dependency id={n.id} key={n.id} />
                ))}
              </div>
            )}
            {checks.map((c, i) => (
              <div key={c.key}>
                {checks[i - 1]?.group !== c.group && <h4 className="check-group">{c.group}</h4>}
                <label className={cn('check-item', visibleChecks.includes(c.key) && 'checked')}>
                  <input
                    type="checkbox"
                    checked={visibleChecks.includes(c.key)}
                    onChange={e => check(c.key, e.target.checked)}
                  />
                  <span>{c.text}</span>
                </label>
              </div>
            ))}
          </>
        ) : (
          <>
            {chosen && (
              <div className="version-bar">
                <Select
                  aria-label="产出版本"
                  value={index}
                  onChange={e => {
                    setEdit(false)
                    setIndex(Number(e.target.value))
                  }}
                >
                  {s.revisions
                    .map((rev, i) => (
                      <option key={rev.id} value={i === s.revisions.length - 1 ? -1 : i}>
                        v{i + 1} · {rev.by === 'human' ? '我' : names[rev.by]} · {when(rev.at).slice(5)}
                      </option>
                    ))
                    .reverse()}
                </Select>
                <span className="grow" />
                <CopyButton text={revisionText(chosen)} />
                {done && !old && !s.stale && (
                  <IconButton
                    title="交付产物到其他阶段或需求"
                    onClick={() => open({ name: 'handoff', id: s.id })}
                  >
                    <Send size={15} />
                  </IconButton>
                )}
                {!old && (
                  <IconButton title="导出产出" onClick={() => exportDoc(s.id)}>
                    <Download />
                  </IconButton>
                )}
              </div>
            )}
            {editing ? (
              <div className="col stretch">
                <textarea
                  autoFocus
                  maxLength={150000}
                  className="notes mono"
                  value={draft}
                  onChange={e => setDraft(e.target.value)}
                />
              </div>
            ) : chosen ? (
              <div className="artifact">
                {needsVerdict(s) &&
                  !old &&
                  !s.stale &&
                  (s.status === 'waiting' && isExecution(s) ? (
                    <ResolutionCard step={s} />
                  ) : (
                    <div className={cn('verdict', done ? 'green' : 'orange')}>
                      {done ? '执行器报告通过' : s.status === 'waiting' ? waitingLabel(s) : '上次执行结果'}
                    </div>
                  ))}
                {!old &&
                  done &&
                  !s.stale &&
                  !s.proofIssue &&
                  chosen.report?.kind === 'done' &&
                  chosen.report.release && (
                    <div className="verdict">
                      发布建议 · {chosen.report.release.level} · {chosen.report.release.reason}
                    </div>
                  )}
                {!old && done && <ReleaseList steps={s.kind === 'accept' ? undefined : [s]} />}
                {s.kind === 'plan' && !done && !old && chosen.by !== 'human' ? (
                  <PlanPreview raw={chosen.content} />
                ) : (
                  <Markdown text={old && chosen.report ? revisionText(chosen) : chosen.content} />
                )}
                {s.kind === 'sign' && signed && done && <Dependency id={signed.id} />}
              </div>
            ) : (
              <Empty icon={FileText} title="尚未产出">
                <p>
                  {blocked
                    ? '前置步骤完成后可以执行。'
                    : s.kind === 'plan'
                      ? '让执行器拆分任务，或自己编排任务。'
                      : '对话生成的结果和手动编辑的版本会保存在这里。'}
                </p>
                {idle && (
                  <Button onClick={() => changeTab('chat')}>
                    <MessageCircle size={15} />
                    前往对话
                  </Button>
                )}
                {s.kind === 'plan' && idle && (
                  <Button className="soft" onClick={() => open({ name: 'plan' })}>
                    手动编排任务
                  </Button>
                )}
              </Empty>
            )}
            {!old &&
              idle &&
              ['spec', 'document', 'repository', 'read', 'custom'].includes(s.kind) &&
              !s.write &&
              !needsVerdict(s) &&
              !editing && (
                <Button className="small" onClick={editHandler}>
                  <PenLine size={13} />
                  {r ? '编辑产出' : '手动录入'}
                </Button>
              )}
          </>
        )}
      </div>
      {done ? (
        <Complete />
      ) : (
        idle &&
        !old && (
          <>
            {editing ? (
              <div className="bottom-actions">
                <Button
                  onClick={() => {
                    setDraft(output(s))
                    setEdit(false)
                  }}
                >
                  取消
                </Button>
                <Button
                  className="primary grow"
                  disabled={!draft.trim() || draft.trim() === output(s)}
                  onClick={editHandler}
                >
                  保存新版本
                </Button>
              </div>
            ) : special ? (
              <div className="bottom-actions">
                {!!s.deps.length && (
                  <Button onClick={feedback}>
                    <Undo2 size={15} />
                    退回
                  </Button>
                )}
                <Button
                  className="primary grow"
                  onClick={finish}
                  disabled={
                    meeting
                      ? !draft.trim()
                      : s.kind === 'accept'
                        ? count !== checks.length || !count || !!outstanding.length
                        : false
                  }
                >
                  {meeting
                    ? manual
                      ? '确认并交付'
                      : '确认会议笔记'
                    : s.kind === 'sign'
                      ? signed
                        ? documentNodes(w).length
                          ? '签署全部 ' + (1 + documentNodes(w).length) + ' 份文档'
                          : '签署 Spec v' + signed.revisions.length
                        : '确认上游产出'
                      : '确认交付'}
                  <Check size={16} />
                </Button>
              </div>
            ) : s.kind === 'plan' ? (
              <div className="bottom-actions">
                {!r && <Button onClick={() => exec(s.id, '')}>生成任务</Button>}
                <Button className="primary grow" onClick={() => open({ name: 'plan' })}>
                  <GitFork size={15} />
                  编辑并确认任务
                </Button>
              </div>
            ) : needsVerdict(s) && r ? (
              <div className="bottom-actions">
                {!!s.deps.length && (
                  <Button onClick={feedback}>
                    <Undo2 size={15} />
                    退回上游
                  </Button>
                )}
                <Button className="primary grow" onClick={() => changeTab('chat')}>
                  补充指令并重试
                </Button>
              </div>
            ) : s.status === 'waiting' && r ? (
              <div className="bottom-actions">
                <Button onClick={() => changeTab('chat')}>继续讨论</Button>
                <Button className="primary grow" disabled={!!s.feedback} onClick={finish}>
                  {s.kind === 'spec' && w.steps.some(n => n.kind === 'sign' && n.deps.includes(s.id))
                    ? documentNodes(w).length
                      ? '确认并展开文档编写'
                      : '送交确认'
                    : '确认产出'}
                  <ArrowRight size={15} />
                </Button>
              </div>
            ) : null}
          </>
        )
      )}
    </>
  )
}
function PlanPreview({ raw }: { raw: string }) {
  const { flow } = useStudio()
  try {
    const tickets = flow.demo ? parsePlan(raw) : proposal(raw)
    const issue = flow.demo ? '' : taskIssue(tickets)
    return (
      <>
        <div className="decision">
          <GitFork size={19} />
          <div>
            <b>{tickets.length} 项任务 · 按交付结果展开</b>
            <p>
              按依赖分为 {waves(tickets).length} 层，可先启动 {waves(tickets)[0].length} 项。
            </p>
          </div>
        </div>
        {issue && <div className="warning-block">{issue} 可在确认前编辑或重新拆分。</div>}
        {tickets.map(t => (
          <div key={t.id} className="ticket-intro">
            <b>
              {t.id} · {t.title} · {strategyName(t)}
            </b>
            <p>{t.brief}</p>
            {t.criteria.map((c, i) => (
              <small key={i}>· {c}</small>
            ))}
            <em>{t.after.length ? '依赖 ' + t.after.join('、') : '无前置任务'}</em>
          </div>
        ))}
      </>
    )
  } catch (e) {
    return (
      <>
        <div className="warning-block">{(e as Error).message}</div>
        <pre>{raw}</pre>
      </>
    )
  }
}
