import { workLabel } from '../shared/task-graph'
import { useState, useEffect } from 'react'
import { ArrowRight, BookOpen, Search, FileText, Terminal, Clock3, SearchX } from 'lucide-react'
import { names } from '../shared/types'
import { TemplateEditor } from './TemplateEditor'
import { Templates, SaveTemplate, Stages } from './Templates'
import { Handoff, Resources } from './Collaboration'
import { ownsRun, stagesOf } from '../shared/workflow'
import type { Run } from '../shared/types'
import type { Overlay } from './ui'
import { useStudio, when, clock, Button, Modal, StateTag, Glyph, Empty, api } from './ui'
import { DocumentPicker } from './Documents'
import { Plan } from './Plan'
import { SettingsPanel, SkillBrowser } from './Settings'
import { Assign, Edit, Dependencies, Feedback } from './NodeSettings'
import { NewFlow, Projects, Project, AddMaterial, Article } from './Projects'

export function Overlays({ mode }: { mode: Overlay }) {
  const { flow: w, selected } = useStudio()
  const s = 'id' in mode && mode.id ? w.steps.find(s => s.id === mode.id) || selected : selected
  switch (mode.name) {
    case 'documents':
      return <DocumentPicker confirmId={mode.confirmId} />
    case 'new':
      return <NewFlow template={mode.template} />
    case 'designer':
      return (
        <TemplateEditor id={mode.id} graph={mode.graph}>
          {child => <Overlays key={child.name} mode={child} />}
        </TemplateEditor>
      )
    case 'templates':
      return <Templates initial={mode.id} />
    case 'saveTemplate':
      return <SaveTemplate id={mode.id} />
    case 'stages':
      return <Stages />
    case 'handoff':
      return <Handoff step={s} />
    case 'resources':
      return <Resources initial={mode.phase} />
    case 'material':
      return <AddMaterial initial={mode.phase} />
    case 'projects':
      return <Projects />
    case 'project':
      return <Project />
    case 'article':
      return <Article key={mode.id} id={mode.id} />
    case 'plan':
      return <Plan />
    case 'settings':
      return (
        <SettingsPanel
          tab={mode.tab}
          initial={mode.agent}
          sandbox={mode.sandbox}
          pickSource={mode.pickSource}
        />
      )
    case 'skills':
      return <SkillBrowser skill={mode.skill} />
    case 'edit':
      return <Edit s={s} />
    case 'add':
      return <Edit initial={mode.phase} />
    case 'depend':
      return <Dependencies s={s} highlight={mode.from} />
    case 'assign':
      return <Assign s={s} />
    case 'feedback':
      return <Feedback s={s} />
    case 'help':
      return <Help />
    case 'search':
      return <Find />
    case 'preview':
      return mode.id ? <Archived id={mode.id} /> : null
  }
}

function Find() {
  const { flow: w, open, focus, select, runs, surface, summaries, chats, sync } = useStudio()
  const [q, set] = useState('')
  const find = (s: string) => s.toLowerCase().includes(q.trim().toLowerCase())
  const results = w.steps.filter(
    s =>
      find([s.title, s.ticket, s.skill, s.prompt, w.tickets.find(t => t.id === s.ticket)?.title].join(' ')) ||
      s.messages.some(m => find(m.text)) ||
      s.revisions.some(r => find(r.content)),
  )
  const files = w.materials.filter(m => find(m.name) || find(m.content))
  const matches = q.trim()
    ? runs.filter(r =>
        find(
          [r.title, r.node, names[r.agent], r.model, r.sourceName, r.sandbox, r.command, r.error].join(' '),
        ),
      )
    : []
  const close = () => open(null)
  if (surface !== 'flow') {
    const hits = [...summaries, ...chats]
      .filter(i => find(i.name + ' ' + i.root))
      .sort((a, b) => b.updated - a.updated)
    return (
      <Modal title="搜索工作台" icon={Search} onClose={close}>
        <div className="form">
          <input
            autoFocus
            placeholder="查找需求、项目目录或对话…"
            value={q}
            onChange={e => set(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && hits[0]) void sync(hits[0].id, true)
            }}
          />
          <div className="finder">
            {hits.map(i => (
              <button key={i.id} className="ref-row" onClick={() => sync(i.id, true)}>
                <span className="ellipsis grow">{i.name}</span>
                <small>{i.chat ? '对话' : i.stage}</small>
              </button>
            ))}
            {!hits.length && <p className="hint">没有匹配结果</p>}
          </div>
        </div>
      </Modal>
    )
  }
  function go(id: string) {
    close()
    focus(id)
  }
  return (
    <Modal title="搜索工作台" sub={w.name} icon={Search} onClose={close}>
      <div className="form">
        <input
          placeholder="查找节点、消息、资料、产出或执行器…"
          autoFocus
          value={q}
          onChange={e => set(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && results[0]) go(results[0].id)
          }}
        />
        <div className="finder">
          {results.map(s => (
            <button className="ref-row" key={s.id} onClick={() => go(s.id)}>
              <Glyph s={s} size="sm" />
              <span className="grow ellipsis">{workLabel(w, s)}</span>
              <small>{stagesOf(w)[s.phase]}</small>
              <StateTag w={w} s={s} plain />
            </button>
          ))}
          {files.map(m => (
            <button className="ref-row" key={m.id} onClick={() => open({ name: 'article', id: m.id })}>
              <FileText size={16} />
              <span className="grow ellipsis">{m.name}</span>
              <small>需求资料</small>
            </button>
          ))}
          {matches.map(r => (
            <button
              className="ref-row"
              key={r.id}
              onClick={() => {
                if (w.steps.some(s => ownsRun(s, r))) {
                  go(r.node)
                  select(r.node, 'events', r.id)
                } else open({ name: 'preview', id: r.id })
              }}
            >
              <Terminal size={16} />
              <span className="grow ellipsis">
                {names[r.agent]} · {r.title}
              </span>
              <small>{when(r.start)}</small>
            </button>
          ))}
          {!results.length && !files.length && !matches.length && (
            <Empty icon={SearchX} title="未找到匹配内容" />
          )}
        </div>
      </div>
    </Modal>
  )
}
function Archived({ id }: { id: string }) {
  const [run, set] = useState<Run>()
  const { open, flow } = useStudio()
  const step = flow.archived.find(s => s.messages.some(m => m.runId === id))
  useEffect(() => {
    void api<Run>({ cmd: 'runInfo', id }).then(set)
  }, [id])
  return (
    <Modal
      title={'历史运行 · ' + (run?.title || '')}
      icon={Clock3}
      size="large article"
      onClose={() => open(null)}
    >
      {run && (
        <div className="form">
          <b>
            {names[run.agent]} · {when(run.start)}
          </b>
          {step?.messages
            .filter(m => m.runId === id)
            .map(m => (
              <div key={m.id}>
                <h4>{m.role === 'human' ? '我' : names[run.agent]}</h4>
                <pre>{m.text}</pre>
              </div>
            ))}
          <details className="input-details">
            <summary>当次完整输入</summary>
            <pre>{run.prompt}</pre>
          </details>
          {run.events.map((e, i) => (
            <details key={i} className="input-details">
              <summary>
                {clock(e.at)} · {e.title}
              </summary>
              <pre>{e.detail}</pre>
            </details>
          ))}
        </div>
      )}
    </Modal>
  )
}
function Help() {
  const { open } = useStudio()
  const rows = [
    [
      '01',
      '工作台与需求',
      '新建需求时选择主项目和附加仓库，添加文件、网址或粘贴正文。每个仓库单独研读。进入需求后可为不同节点指定 Bot。「设置 → 流程编排」可以编辑内置模板的副本。',
    ],
    [
      '02',
      '需求拆分',
      '研读与会议结论汇合后，AI 先问，你再反问。完成反问时选择文档。确认主 Spec 后可并行编写、分别审阅，统一签署后点击「开始实施」。',
    ],
    [
      '03',
      '分项开发',
      '每张任务卡对应一项可验收的交付。打开卡片看目标、执行人、证据和依赖。默认在一次执行中完成实施与自测。共享工程按顺序写入。勾选「隔离并行实施」后使用独立 Git 副本，审查后由你核对并合入。',
    ],
    [
      '04',
      '验证与验收',
      '在交付总览检查待办和每条 Spec 的任务、动向。核对集成测试后逐项签收。发现偏差可退回上游。工具记录能辅助核查，不能证明业务正确。',
    ],
  ]
  return (
    <Modal
      title="Tandem · 使用指南"
      icon={BookOpen}
      onClose={() => open(null)}
      footer={
        <>
          <Button onClick={() => open({ name: 'projects' })}>切换需求</Button>
          <Button className="primary" onClick={() => open({ name: 'new' })}>
            新建需求
            <ArrowRight size={14} />
          </Button>
        </>
      }
    >
      <div className="form guide">
        {rows.map(([i, k, d]) => (
          <div className="guide-row" key={i}>
            <span>{i}</span>
            <div>
              <b>{k}</b>
              <p>{d}</p>
            </div>
          </div>
        ))}
        <hr />
        <h3>执行器、Bot 与独立对话</h3>
        <p>
          从「设置」选择 Agent，可检测、下载安装和登录。将 Agent 与模型保存为执行器方案，再给 Bot
          设定角色、指令和运行环境。「设置 → Agent 沙箱」提供独立安装、技能选择和 Codex MCP
          配置。沙箱使用当前账户运行。「新对话」可直接和 Agent 或 Bot 沟通，不会推进需求。
        </p>
        <h3>归档与恢复</h3>
        <p>
          在侧栏将鼠标移到需求或对话上，点击归档图标。归档保留资料、产出、对话和运行记录。到左下角「归档」搜索并预览，点「恢复并打开」即可继续。恢复时需要重新授权工程写入。
        </p>
        <h3>技术排查与业务决定</h3>
        <p>
          新需求遇到明确的技术阻塞时，原 Bot 最多追加一轮排查。「流程设置」里可以关闭，也能另行允许向一个上游
          Bot 只读提问一次。两者分别计入用量。 「需要你决定」会列出问题、影响和建议。遇到能查明的事项，点「让
          Bot 查证」。 到「交付总览 → 上线前核验」记录目标环境的检查结果。核验记录与人工签收分开管理。
        </p>
        <h3>阶段交付与协作</h3>
        <p>
          连线可设为只控制先后、传递产出或包含对话。「产出」的小飞机会把最新已确认版本作为资料交给指定阶段或其他需求。通过「协作」手动向另一个节点的
          Bot 提问，是否附带产出由你决定。
        </p>
        <h3>在画布上操作</h3>
        <p>
          单击打开节点，双击编辑。点击卡片底部的角色分配
          Bot、执行器和模型。拖动连接点添加依赖。滚轮缩放，拖动空白处平移。「上下文」可预览指令和管理依赖。
        </p>
        <div className="row">
          <kbd>Ctrl N</kbd>新建 <kbd>Ctrl K</kbd>搜索 <kbd>Ctrl B</kbd>收起侧栏 <kbd>Esc</kbd>关闭面板
        </div>
        <p className="hint">
          工作流通过已登录的 CLI 执行。只有模型和 CLI
          公开的事件才会出现在动向中。运行记录可能包含敏感信息，请谨慎导出。
        </p>
      </div>
    </Modal>
  )
}
