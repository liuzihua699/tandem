import { realpathSync, statSync, mkdirSync } from 'node:fs'
import { isAbsolute, normalize, sep, join, dirname } from 'node:path'
import { assignment, botSummary, botOf, linkedLibrary } from '../shared/bots.ts'
import { gatewayEnv, invocation } from './agents/routing.ts'
import { sourceFor } from '../shared/sources.ts'
import { AgentSandboxes } from './agents/sandbox.ts'
import { startMcpSession } from './agents/mcp-session.ts'
import { chatLinks, materialLinks, sandboxTools } from '../shared/mcp.ts'
import { cautious } from '../shared/catalog.ts'
import type { IssueProjects } from './issue-project.ts'
import { overallVerification } from '../shared/issue-release.ts'
import type { Store } from './store.ts'
import {
  change,
  begin,
  settle,
  createFlow,
  node,
  ready,
  isWrite,
  isManual,
  executor,
  effectiveModel,
  output,
  notice,
  step,
  summary,
  finishMerge,
  blockers,
  workspaceOf,
  materialsFor,
  consultationRequest,
  sandboxOf,
} from '../shared/workflow.ts'
import { Spaces } from './spaces.ts'
import { deliver } from '../shared/delivery.ts'
import { pendingReason, isExecution } from '../shared/resolution.ts'
import { compose, defaultsFor } from '../shared/prompts.ts'
import { names } from '../shared/types.ts'
import { blankId, defaultId, templateInfo } from '../shared/templates.ts'
import type {
  Agent,
  AgentConfig,
  Workflow,
  Step,
  Settings,
  Action,
  ProjectInput,
  Notice,
  RunInfo,
  Probe,
  Result,
  Trace,
  Snapshot,
  DeliveryRequest,
  ChatInput,
  ModelSource,
  Source,
} from '../shared/types.ts'
import { demoJob } from './example.ts'
import { probe } from './agents/probe.ts'
import { envForChild, issueAgentEnv, launch, makeCommand } from './agents/process.ts'
import { cleanLog } from './agents/stream.ts'
import { snapshot as workingTree, changes } from './changes.ts'

type Active = {
  flow: string
  id: string
  root: string
  write: boolean
  cancelled: boolean
  consulting?: boolean
  mayInvestigate?: boolean
  consultFor?: string
  scheduled?: boolean
  space?: string
  stop?: () => void
}
const message = (err: unknown) => (err instanceof Error ? err.message : String(err))
const key = (p: string) =>
  (process.platform === 'win32' ? normalize(p).toLowerCase() : normalize(p)).replace(/[\\/]+$/, '') + sep
type Vault = { seal: (plain: string) => Promise<Buffer>; open: (data: Buffer) => Promise<string> }
const scopeOf = (s: ModelSource) => JSON.stringify([s.id, s.agent, s.sandbox, s.mode, s.target])
export class Engine {
  private vault?: Vault
  db: Store
  load: Parameters<typeof compose>[3]
  notify: (n: Notice) => void
  private active = new Map<string, Active>()
  private probes: Partial<Record<Agent, Probe>> = {}
  private checks = new Map<string, Promise<Probe>>()
  private queued = new Set<string>()
  private closed = false
  readonly issueProjects?: IssueProjects
  private spaces?: Spaces
  private chatDir?: string
  private boxes?: AgentSandboxes
  get sandboxes() {
    if (!this.boxes) throw Error('未配置 Agent 沙箱目录')
    return this.boxes
  }
  private projectLocks = new Map<string, string>()
  constructor(
    db: Store,
    load: Parameters<typeof compose>[3],
    notify: (n: Notice) => void,
    copyRoot?: string,
    vault?: Vault,
    issueProjects?: IssueProjects,
  ) {
    this.issueProjects = issueProjects
    this.vault = vault
    if (copyRoot) {
      this.spaces = new Spaces(copyRoot)
      this.chatDir = join(dirname(copyRoot), 'chats')
      this.boxes = new AgentSandboxes(join(dirname(copyRoot), 'agent-sandboxes'))
    }
    this.db = db
    this.load = load
    this.notify = notify
  }
  get busy() {
    return this.active.size > 0 || this.projectLocks.size > 0
  }
  get scheduling() {
    return this.queued.size > 0
  }
  get running() {
    return this.active.size
  }
  private refresh(flow?: string) {
    this.notify({ kind: 'refresh', flow })
  }
  snapshot(id?: string, remember = true): Snapshot {
    const items = this.db.list().filter(item => !item.issueRoom)
    const ids = items.filter(i => !i.archivedAt)
    const archives = items.filter(i => i.archivedAt).sort((a, b) => b.archivedAt! - a.archivedAt!)
    const last = this.db.last
    const key = id ? ids.find(r => r.id === id)?.id : (ids.find(r => r.id === last)?.id ?? ids[0]?.id)
    if (remember && key && last !== key) this.db.last = key
    return {
      flow: key ? this.db.active(key) : undefined,
      templates: [
        ...[defaultId, blankId].map(id => templateInfo(id, this.db.template(id))),
        ...this.db.templates(),
      ],
      defaultTemplate: this.db.defaultTemplate,
      archives,
      summaries: ids.filter(i => !i.chat),
      chats: ids.filter(i => i.chat),
      settings: this.db.settings,
      probes: this.probes,
      runs: key ? this.db.runs(key) : [],
    }
  }
  archive(id: string) {
    this.editable(id)
    const w = this.db.get(id)
    if (w.demo || w.issueRoom) throw Error('仅可归档需求和对话')
    if (w.archivedAt) return
    if (summary(w).running || Array.from(this.active.values()).some(task => task.flow === id))
      throw Error('有任务正在运行，请等待结束或先停止再归档')
    w.archivedAt = Date.now()
    w.auto = false
    w.writeAllowed = false
    this.db.save(w)
    this.queued.delete(id)
    if (this.db.last === id) this.db.last = undefined
    this.refresh()
  }
  readArchive(id: string) {
    const w = this.db.get(id)
    if (!w.archivedAt || w.demo) throw Error('这条记录不在归档中')
    return w
  }
  restore(id: string) {
    const w = this.readArchive(id)
    delete w.archivedAt
    this.db.save(w)
    this.refresh()
  }
  chat(p: ChatInput, issueRoom = false) {
    if (issueRoom && (p.root || p.write || !p.bot)) throw Error('Issue 讨论需要角色和独立的只读环境。')
    const w = createFlow(
      { name: '新对话', goal: '', root: p.root, agent: p.agent },
      this.db.template(blankId),
    )
    if (p.root) {
      if (!isAbsolute(p.root) || !statSync(p.root).isDirectory()) throw Error('请选择本机工程目录')
      w.root = realpathSync.native(p.root)
    } else {
      if (!this.chatDir) throw Error('缺少本地对话目录')
      w.root = join(this.chatDir, w.id)
      mkdirSync(w.root, { recursive: true })
    }
    if (issueRoom) {
      w.issueRoom = true
      w.name = 'Issue 讨论 · ' + p.bot!.name
    }
    w.chat = { bound: !!p.root }
    w.origin = '独立对话'
    w.stages = ['独立对话']
    w.steps = [
      {
        ...step('dialog', '独立对话', 'custom', 0, []),
        ...assignment(p.bot, p.agent, p.model, p.sandbox, p.sourceId, p.profileId),
        write: !!p.write && !!p.root,
        materials: false,
      },
    ]
    this.db.save(w)
    if (!issueRoom) this.db.last = w.id
    this.refresh()
    return w
  }
  issueTurn(flow: string, text: string, guide: string) {
    return new Promise<string>((resolve, reject) => {
      this.executeNode(flow, 'dialog', text, undefined, { guide, resolve, reject })
    })
  }
  renameChat(id: string, name: string) {
    const w = this.db.active(id)
    if (w.issueRoom) throw Error('请在 Issue 工作台管理讨论。')
    if (!w.chat) throw Error('该项目不是独立对话')
    w.name = name
    w.updated = Date.now()
    this.db.save(w)
    this.refresh(id)
  }
  private repositoryPaths(paths?: string[]) {
    return paths?.map((path, i) => {
      if (!isAbsolute(path)) throw Error('附加仓库需要绝对路径')
      try {
        const real = realpathSync.native(path)
        if (statSync(real).isDirectory()) return real
      } catch {}
      throw Error('无法访问附加仓库 ' + (i + 1) + '，请检查目录及访问权限')
    })
  }
  create(p: ProjectInput, materials?: Source[], templateId?: string) {
    if (!isAbsolute(p.root)) throw Error('请选择绝对路径的项目目录')
    let root
    try {
      root = realpathSync.native(p.root)
      if (!statSync(root).isDirectory()) throw Error()
    } catch {
      throw Error('项目目录不可访问，请确认目录存在且有访问权限')
    }
    if (!p.name.trim()) throw Error('请给流程取名')
    const w = createFlow(
      { ...p, root, repositories: this.repositoryPaths(p.repositories) },
      this.db.template(templateId || this.db.defaultTemplate),
      this.db.settings,
    )
    if (materials?.length) change(w, { type: 'materials', items: materials })
    this.db.save(w)
    this.db.last = w.id
    return w
  }
  deliver(request: DeliveryRequest & { preview?: boolean; expected?: number }) {
    this.editable(request.flow)
    this.editable(request.target)
    const source = this.db.active(request.flow)
    const dest = request.flow === request.target ? source : this.db.active(request.target)
    if (source.issueRoom || dest.issueRoom) throw Error('Issue 讨论不参与跨需求交付。')
    const result = deliver(source, dest, request)
    if (!request.preview) {
      this.db.transfer(source, dest)
      this.refresh()
    }
    return result
  }
  async enroll(value: Settings, credential: { id: string; secret: string }) {
    const { id, secret } = credential
    const src = value.sources.find(s => s.id === id)
    if (!src || src.mode !== 'gateway') throw Error('只有自定义网关可以保存密钥。')
    if (
      !/^[\x21-\x7e]{8,4096}$/.test(secret) ||
      JSON.stringify(value).includes(JSON.stringify(secret).slice(1, -1))
    )
      throw Error('密钥仅能填入专用密钥框，不可写入可见设置。')
    if (!this.vault) throw Error('系统密钥保护不可用。')
    const previous = JSON.stringify(this.db.settings)
    let sealed: string
    try {
      sealed = (await this.vault.seal(JSON.stringify({ scope: scopeOf(src), secret }))).toString('base64')
    } catch {
      throw Error('系统无法加密网关密钥，未保存。')
    }
    if (this.closed || previous !== JSON.stringify(this.db.settings))
      throw Error('配置已变动，请刷新后重试。')
    return this.settings(value, { id, sealed })
  }
  private async gatewayKey(source: ModelSource): Promise<string> {
    const encrypted = this.db.ciphertext(source.id)
    if (!encrypted || !this.vault) throw Error('找不到网关密钥，请在模型来源中重新设置。')
    try {
      const { scope, secret } = JSON.parse(await this.vault.open(Buffer.from(encrypted, 'base64')))
      if (scope !== scopeOf(source) || typeof secret !== 'string') throw Error()
      return secret
    } catch {
      throw Error('密钥无法在当前系统或网关使用。请重新配置模型来源。')
    }
  }
  settings(value: Settings, enrollment?: { id: string; sealed: string }) {
    const prev = this.db.settings
    const changed = (Object.keys(value.agents) as Agent[]).filter(
      a => JSON.stringify(value.agents[a]) !== JSON.stringify(prev.agents[a]),
    )
    if (this.busy && changed.length) throw Error('运行结束后才能修改执行器配置')
    value = linkedLibrary(value)
    if (this.busy && (enrollment || JSON.stringify(value.sources) !== JSON.stringify(prev.sources)))
      throw Error('请在当前执行结束后修改模型来源。')
    for (const source of value.sources) {
      const before = prev.sources.find(s => s.id === source.id)
      if (before && scopeOf(source) !== scopeOf(before)) throw Error('更改提供方、环境或地址请新建模型来源。')
      if (source.mode === 'gateway' && enrollment?.id !== source.id && !this.db.ciphertext(source.id))
        throw Error('请为网关配置 API 密钥。')
    }
    for (const link of [...value.profiles, ...value.bots])
      if (link.sourceId) {
        if (!link.agent || !link.model) throw Error('请为「' + link.name + '」选择 Agent 和模型。')
        sourceFor(value, link.sourceId, link.agent, link.sandbox)
      }
    if (
      [...value.profiles, ...value.bots, ...value.sources].some(
        v => v.sandbox && !value.sandboxes.some(b => b.id === v.sandbox && b.agent === v.agent),
      )
    )
      throw Error('请先为关联的 Bot、执行器或模型来源重新选择沙箱')
    if (JSON.stringify(prev.sandboxes) !== JSON.stringify(value.sandboxes)) {
      if (this.busy) throw Error('请在当前执行结束后修改沙箱')
      for (const box of value.sandboxes) {
        const old = prev.sandboxes.find(b => b.id === box.id)
        if (JSON.stringify(old) !== JSON.stringify(box)) this.sandboxes.open(box)
      }
    }
    this.db.saveSettings(value, enrollment)
    for (const a of changed) delete this.probes[a]
    this.refresh()
    if (value.concurrency !== prev.concurrency) this.tick()
    return changed
  }
  async inspect(agent: Agent, value?: AgentConfig) {
    const cfg = value || this.db.settings.agents[agent]
    const tag = agent + JSON.stringify(cfg)
    if (this.checks.has(tag)) return this.checks.get(tag)!
    const promise = probe(agent, cfg)
    this.checks.set(tag, promise)
    try {
      const result = await promise
      if (!this.closed && JSON.stringify(cfg) === JSON.stringify(this.db.settings.agents[agent])) {
        this.probes[agent] = result
        this.refresh()
      }
      return result
    } finally {
      this.checks.delete(tag)
    }
  }
  private editable(id: string) {
    if (this.projectLocks.has(id)) throw Error('工程正在合入或提交 PR，请稍后再操作此流程。')
  }
  async withIssueSubmission<T>(flow: string, work: () => Promise<T>) {
    this.editable(flow)
    const w = this.db.active(flow)
    if (!w.issue || !w.root) throw Error('此需求没有绑定 Issue 工程。')
    const root = key(w.root)
    const overlaps = (other: string) => root.startsWith(other) || other.startsWith(root)
    if (
      w.auto ||
      Array.from(this.active.values()).some(t => t.flow === flow || overlaps(t.root)) ||
      Array.from(this.projectLocks.values()).some(overlaps)
    )
      throw Error('请先暂停调度并等待同一工程的任务结束。')
    return this.withProjectLock(flow, root, work)
  }
  private async withProjectLock<T>(flow: string, root: string, work: () => Promise<T>) {
    this.projectLocks.set(flow, root)
    try {
      return await work()
    } finally {
      this.projectLocks.delete(flow)
      this.tick()
    }
  }
  private storage() {
    if (!this.spaces) throw Error('未配置隔离工作区')
    return this.spaces
  }
  spacePath(flow: string, id: string) {
    const w = this.db.active(flow),
      s = node(w, id)
    if (!s.space || w.demo) throw Error('没有可用的隔离区')
    return this.storage().path(s.space)
  }
  private pendingMerge(flow: string, id: string) {
    const w = this.db.active(flow),
      s = node(w, id)
    if (!s.merge || !s.space || s.status === 'done' || blockers(w, s).length)
      throw Error('尚未完成独立审查或已合入')
    return { w, s, space: s.space }
  }
  async mergePreview(flow: string, id: string) {
    const { w, s, space } = this.pendingMerge(flow, id)
    if (w.demo)
      return { digest: '0'.repeat(64), content: '演练只模拟合入，不会操作任何文件。', files: [], root: '' }
    const patch = await this.storage().preview(w.root, space)
    const review = w.steps.find(n => n.space === s.space && n.kind === 'review')
    if (!review?.reviewed || review.reviewed !== patch.digest)
      patch.conflict = '隔离副本与审查时不一致。请先重新运行独立审查。'
    return patch
  }
  async merge(flow: string, id: string, digest: string) {
    this.editable(flow)
    const { w, s, space } = this.pendingMerge(flow, id)
    const root = key(w.root || w.id)
    if (
      !w.demo &&
      (!this.allowed(w, { ...s, write: true, space: undefined }) ||
        Array.from(this.active.values()).some(t => t.root === root))
    )
      throw Error('请等待同一项目当前批次的任务结束后再合入')
    if (!w.demo && w.steps.find(n => n.space === space && n.kind === 'review')?.reviewed !== digest)
      throw Error('请先完成对应版本的独立审查')
    return this.withProjectLock(flow, root, async () => {
      const files = w.demo ? [] : await this.storage().apply(w.root, space, digest)
      const current = this.db.active(flow)
      finishMerge(current, id, files)
      this.db.save(current)
      this.refresh(flow)
      return current
    })
  }
  change(flow: string, op: Action) {
    this.editable(flow)
    const w = this.db.active(flow)
    if (w.issueRoom) throw Error('请在 Issue 工作台中操作。')
    if (w.chat && op.type !== 'write' && op.type !== 'assign') throw Error('独立对话不使用工作流编排')
    if (
      op.type === 'project' &&
      op.repositories &&
      JSON.stringify(op.repositories) !== JSON.stringify(w.repositories ?? [])
    )
      op = { ...op, repositories: this.repositoryPaths(op.repositories) }
    change(w, op, this.db.settings)
    this.db.save(w)
    if ((op.type === 'auto' && !op.enabled) || (op.type === 'write' && !op.allow)) this.vetoRetries(flow)
    if (w.auto) this.queued.add(flow)
    else this.queued.delete(flow)
    this.refresh(flow)
    this.tick()
    return this.db.active(flow)
  }
  private vetoRetries(flow: string) {
    for (const task of this.active.values()) if (task.flow === flow) task.mayInvestigate = false
  }
  private allowed(w: Workflow, s: Step) {
    const root = key(workspaceOf(w, s) || w.id)
    const overlaps = (other: string) => other.startsWith(root) || root.startsWith(other)
    if (Array.from(this.projectLocks.values()).some(overlaps)) return false
    if (w.demo) return true
    const writing = isWrite(s) || cautious(executor(w, s))
    return !Array.from(this.active.values()).some(task => {
      if (!overlaps(task.root)) return false
      if (s.space && task.space && s.space !== task.space) return false
      if (s.space && !task.space) return task.write
      if (!s.space && task.space) return writing
      return task.write || writing
    })
  }
  private tick() {
    if (this.closed) return
    const count = this.db.settings.concurrency
    for (const id of this.queued) {
      if (this.projectLocks.has(id)) continue
      if (this.active.size >= count) break
      const w = this.db.active(id)
      if (!w.auto) {
        this.queued.delete(id)
        continue
      }
      const todo = ready(w).filter(
        s => !isManual(s) && s.kind !== 'challenge' && (!isWrite(s) || w.demo || w.writeAllowed),
      )
      for (const s of todo) {
        if (this.active.size >= count) break
        if (!this.allowed(w, s)) continue
        try {
          this.run(id, s.id, '')
        } catch (err) {
          const current = this.db.active(id)
          const target = node(current, s.id)
          target.status = 'error'
          target.lastError = message(err)
          current.auto = false
          this.db.save(current)
          this.queued.delete(id)
          this.refresh(id)
          break
        }
      }
      if (!todo.length && !w.steps.some(s => s.status === 'running')) {
        w.auto = false
        this.db.save(w)
        this.queued.delete(id)
        this.refresh(id)
      }
    }
  }
  consult(flow: string, id: string, to: string, question: string, attach: boolean) {
    return this.askPeer(flow, id, to, question, attach)
  }
  private askPeer(
    flow: string,
    id: string,
    to: string,
    question: string,
    attach: boolean,
    consultFor?: string,
  ) {
    if (this.closed) throw Error('窗口正在关闭')
    if (!question.trim() || to === id) throw Error('请填写问题，并选择其他节点')
    const w = this.db.active(flow),
      source = node(w, id),
      peer = node(w, to),
      settings = this.db.settings
    this.editable(flow)
    if (consultFor) {
      const request = consultationRequest(w, source)
      if (request?.run !== consultFor || request.to !== to || request.question !== question || attach)
        throw Error('上游或产出版本已改变')
      if (isWrite(source) && !w.writeAllowed) throw Error('请先授权在项目目录写入')
    }
    if (w.exchanges?.some(q => q.from === id && q.status === 'running'))
      throw Error('当前节点正在等待协作回复')
    if (this.active.size >= settings.concurrency) throw Error('已达到并发上限，请等待当前执行结束')
    const proxy = {
      ...step(source.id, '协作 · ' + peer.title, 'custom', peer.phase, [], peer.skill),
      bot: botOf(peer),
      sandbox: sandboxOf(peer),
      sourceId: peer.bot?.sourceId ?? peer.sourceId,
      extraRoot: peer.extraRoot,
      agent: peer.agent,
      model: peer.model,
      materials: false,
    }
    if (!this.allowed(w, proxy)) throw Error('当前项目正在写入，请在本次运行结束后操作')
    const agent = executor(w, proxy)
    const model = effectiveModel(agent, proxy, agent === 'demo' ? '' : settings.agents[agent].model)
    const runId = crypto.randomUUID(),
      start = Date.now()
    if (attach && !output(source)) throw Error('当前没有可附带的有效产出')
    proxy.prompt =
      '这是节点间的一次只读协作。以「' +
      peer.title +
      '」的视角回答「' +
      (consultFor ? '下游节点' : source.title) +
      '」提出的问题。只提供意见、证据与待确认点，不执行对方的开发任务，不替任何节点确认，也不递归调用其他 Agent。'
    const user = JSON.stringify(
      {
        问题: question,
        发起方产出: attach ? output(source) : undefined,
        接收方职责: peer.prompt || peer.title,
      },
      null,
      2,
    )
    const prompt = compose(
      { ...w, materials: [], steps: [proxy], tickets: [], goal: '' },
      proxy,
      user,
      this.load,
      settings,
    )
    if (prompt.length > 650000) throw Error('本次协作上下文过长，请精简')
    const info: RunInfo = {
      bot: botSummary(proxy),
      id: runId,
      node: id,
      title: source.title + ' → ' + peer.title + ' · 协作',
      flow,
      status: 'running',
      host: '',
      command: '',
      model,
      agent,
      start,
    }
    ;(w.exchanges ??= []).push({
      id: runId,
      from: id,
      followUpOf: consultFor,
      to,
      fromTitle: source.title,
      toTitle: peer.title,
      fromInstance: source.instanceId,
      toInstance: peer.instanceId,
      question,
      at: start,
      attachment: attach ? source.revisions.length : undefined,
      agent,
      model,
      status: 'running',
    })
    if (consultFor) {
      source.status = 'running'
      source.runId = runId
    }
    notice(
      source,
      (consultFor ? '自动排查 · 只读询问「' : '向「') + peer.title + (consultFor ? '」' : '」发起协作'),
    )
    source.messages.at(-1)!.runId = runId
    w.updated = start
    this.db.start(w, info, prompt)
    const task: Active = {
      flow,
      id,
      root: key(workspaceOf(w, proxy) || w.id),
      write: cautious(agent),
      cancelled: false,
      consulting: true,
      consultFor,
      mayInvestigate: !!consultFor,
      scheduled: w.auto,
    }
    this.active.set(runId, task)
    this.refresh(flow)
    void this.execute(task, w, proxy, prompt, user, info, settings)
    return runId
  }
  run(flow: string, id: string, text: string, consultRevision?: string) {
    if (consultRevision) {
      const w = this.db.active(flow)
      const request = consultationRequest(w, node(w, id))
      if (text.trim() || request?.revision !== consultRevision)
        throw Error('协作请求或版本已改变，请刷新节点')
      return this.askPeer(flow, id, request.to, request.question, false, request.run)
    }
    return this.executeNode(flow, id, text)
  }
  private executeNode(
    flow: string,
    id: string,
    text: string,
    followUpOf?: string,
    room?: { guide: string; resolve: (text: string) => void; reject: (e: Error) => void },
  ) {
    if (this.closed) throw Error('窗口正在关闭')
    this.editable(flow)
    const w = this.db.active(flow),
      s = node(w, id),
      settings = this.db.settings
    if (
      !!room !== !!w.issueRoom ||
      (room && (w.chat?.bound !== false || s.write || w.writeAllowed || !s.bot))
    )
      throw Error('请在 Issue 工作台中发起只读对话。')
    if (s.merge) throw Error('请在产出中核对并合入')
    if (this.active.size >= settings.concurrency) throw Error('已达到并发上限，请等待当前执行结束')
    if (!this.allowed(w, s)) throw Error('同一工程正在使用中。为避免并发写入，请在本次运行结束后操作。')
    if (w.chat && !text.trim()) throw Error('请先输入消息')
    const user = followUpOf
      ? '自动排查 · 1/1。沿已有证据继续调查，遵守原节点权限和验收要求。'
      : text.trim() || defaultsFor[s.kind]
    if (w.chat && w.name === '新对话' && !s.messages.length)
      w.name = Array.from(user.replace(/\s+/g, ' ')).slice(0, 32).join('')
    if (s.kind === 'ask' && s.messages.slice(s.startIndex).some(m => m.role === 'ai') && !text.trim())
      throw Error('请回答上一条问题')
    const prompt = (room ? room.guide + '\n\n' : '') + compose(w, s, user, this.load, settings, !!followUpOf)
    if (prompt.length > 650000) throw Error('本次上下文过长，请精简资料或拆分工作流。没有截断或发送。')
    const runId = crypto.randomUUID()
    begin(w, id, user, runId, !!followUpOf)
    const agent = executor(w, s)
    const model = effectiveModel(agent, s, agent === 'demo' ? '' : settings.agents[agent].model)
    const info: RunInfo = {
      followUpOf,
      bot: w.chat && !s.bot ? undefined : botSummary(s),
      id: runId,
      node: id,
      title: s.title,
      flow,
      status: 'running',
      start: Date.now(),
      agent,
      model,
      host: '',
      command: '',
    }
    this.db.start(w, info, prompt)
    const task: Active = {
      flow,
      id,
      root: key(workspaceOf(w, s) || w.id),
      space: s.space,
      mayInvestigate: !!w.autoResolve && !followUpOf && !text.trim() && !w.demo && !w.chat && isExecution(s),
      scheduled: w.auto,
      write: isWrite(s) || cautious(agent),
      cancelled: false,
    }
    this.active.set(runId, task)
    this.refresh(flow)
    const execution = this.execute(task, w, s, prompt, user, info, settings)
    if (room)
      void execution
        .then(() => {
          if (this.closed) throw Error('应用已关闭')
          const step = node(this.db.active(flow), id)
          const answer = step.messages.find(m => m.runId === runId && m.role === 'ai')
          if (!answer) throw Error(step.lastError || '未收到有效回复')
          room.resolve(answer.text)
        })
        .catch(room.reject)
    return runId
  }
  private async verifyIssueTree(w: Workflow) {
    const project = this.db.issueRecords().links.find(l => l.number === w.issue && l.flow === w.id)?.project
    if (!this.issueProjects || !project || project.root !== w.root || project.number !== w.issue)
      throw Error('无法核对当前 Issue 的独立工程，请检查仓库绑定。')
    return (await this.issueProjects.preview(project)).tree
  }
  private async execute(
    task: Active,
    w: Workflow,
    s: Step,
    prompt: string,
    user: string,
    r: RunInfo,
    settings: Settings,
  ) {
    const emit = (event: Trace) => {
      if (this.closed && !this.active.has(r.id)) return
      if (!r.evidence) r.evidence = { tools: 0, results: 0, changes: 0, commands: 0 }
      if (event.kind === 'tool') r.evidence.tools++
      if (event.kind === 'result') {
        r.evidence.results++
        if (/^命令(?:完成|退出)/.test(event.title)) r.evidence.commands++
      }
      if (event.kind === 'git') r.evidence.changes += event.files?.length ?? 0
      if (event.kind === 'session') {
        r.session = event.detail
        this.db.setRun(r)
      }
      this.db.append(r.id, event)
      this.notify({ kind: 'trace', flow: w.id, node: s.id, runId: r.id, event })
    }
    let cwd = workspaceOf(w, s)
    let reviewed: string | undefined
    let verifiedTree: string | undefined
    let dispose: (() => void) | undefined
    let session: Awaited<ReturnType<typeof startMcpSession>> | undefined
    let result: Result, baseline: Awaited<ReturnType<typeof workingTree>> | undefined
    try {
      const agent = r.agent
      emit({
        kind: 'status',
        title: '准备 ' + names[agent],
        detail: '已组装 ' + prompt.length.toLocaleString() + ' 字符的上下文',
        at: Date.now(),
      })
      let job
      if (agent === 'demo') {
        r.host = '本地'
        r.command = '固定演练 · 无外部调用'
        job = demoJob(w, s, user, emit)
      } else {
        if (s.kind === 'repository' || s.extraRoot) {
          if (!isAbsolute(cwd) || !statSync(cwd).isDirectory() || key(realpathSync.native(cwd)) !== key(cwd))
            throw Error('仓库目录已变化，请重新绑定')
          r.workspace = cwd
          emit({ kind: 'status', title: '只读研读代码仓库', detail: cwd, at: Date.now() })
        }
        const boxId = sandboxOf(s)
        const source = sourceFor(settings, s.bot?.sourceId ?? s.sourceId, agent, boxId)
        if (source) {
          r.sourceName = source.name
          r.sourceId = source.id
          emit({ kind: 'status', title: '模型来源 · ' + source.name, detail: r.model, at: Date.now() })
        }
        const box = boxId ? settings.sandboxes.find(b => b.id === boxId) : undefined
        if (boxId && !box) throw Error('绑定的沙箱不存在，请重新选择。未使用个人 Agent。')
        if (box) {
          r.sandbox = box.name
          emit({
            kind: 'status',
            title: '独立沙箱 · ' + box.name,
            detail:
              '已选择技能 · ' +
              ([...box.skills, ...(box.localSkills ?? []).map(k => k.name)].join('、') || '无') +
              '\n托管 MCP · ' +
              (sandboxTools(box).join('、') || '无'),
            at: Date.now(),
          })
        }
        const isolated = box ? await this.sandboxes.check(box, agent) : undefined
        const found = this.probes[agent]
        const p = isolated ? isolated.probe : found?.ok ? found : await this.inspect(agent)
        if (task.cancelled) throw Error('已停止')
        if (!p.ok) throw Error('无法启动 ' + names[agent] + '。请在执行器设置中检测路径。\n' + p.error)
        if (s.space) {
          emit({ kind: 'status', title: '准备独立 Git 副本 · ' + s.ticket, at: Date.now() })
          cwd = await this.storage().prepare(w.root, s.space)
          r.workspace = cwd
          if (task.cancelled) throw Error('已停止')
          if (s.kind === 'review') reviewed = (await this.storage().preview(w.root, s.space)).digest
          emit({ kind: 'status', title: '使用隔离工作目录', detail: cwd, at: Date.now() })
        }
        if (w.issue && !task.consulting && overallVerification(s)) {
          verifiedTree = await this.verifyIssueTree(w)
          if (task.cancelled) throw Error('已停止')
        }
        if (task.write) {
          emit({ kind: 'status', title: '记录 Git 工作区初始状态', at: Date.now() })
          try {
            baseline = await workingTree(cwd)
          } catch {
            emit({
              kind: 'warning',
              title: '无法对比 Git 工作区，本轮仅展示执行器动向',
              detail: '当前目录可能不是 Git 仓库，或 Git 不可用、改动过多。',
              at: Date.now(),
            })
          }
          if (task.cancelled) throw Error('已停止')
        }
        const route = invocation({
          agent,
          model: r.model,
          write: isWrite(s),
          version: p.version,
          detachedChat: !!w.chat && !w.chat.bound,
          source,
        })
        const { args } = route
        dispose = route.dispose
        const links =
          task.consulting || w.issueRoom ? [] : w.chat ? chatLinks(user) : materialLinks(materialsFor(w, s))
        if (box?.reviewMcp && links.length && s.kind === 'read')
          throw Error('旧版链接读取授权已停用，请在 Agent 沙箱重新选择 MCP 工具，或在资料中保存正文。')
        if (!w.issueRoom && box?.grants?.length && isolated && agent === 'codex') {
          const controller = new AbortController()
          task.stop = () => controller.abort()
          session = await startMcpSession(
            box.grants,
            links,
            (server, tool, chars, ordinal) =>
              emit({
                kind: 'status',
                title: 'MCP 已读取正文',
                detail:
                  server + ' / ' + tool + ' · 第 ' + ordinal + ' 份 · ' + chars.toLocaleString() + ' 字符',
                at: Date.now(),
              }),
            controller.signal,
          )
          if (task.cancelled) throw Error('已停止')
          Object.assign(isolated.env, session.env)
          if (session.args.length)
            emit({
              kind: 'status',
              title: '本轮已连接 MCP',
              detail: Object.keys(session.env).length + ' 个服务 · 仅暴露已授权工具',
              at: Date.now(),
            })
        }
        const cmd = makeCommand(
          p,
          cwd,
          session ? [...session.args, ...args] : args,
          settings.timeout * 60 * 1000,
        )
        if (session) cmd.display = [p.path, ...args].join(' ')
        if (isolated) cmd.env = isolated.env
        if (source?.mode === 'gateway') {
          const secret = await this.gatewayKey(source)
          cmd.env = gatewayEnv(source, secret, cmd.env ?? envForChild(), p.host)
          cmd.redact = secret
        }
        if (w.issueRoom || w.issue) cmd.env = issueAgentEnv(cmd.env ?? envForChild(), agent, cmd.host)
        if (task.cancelled || this.closed) throw Error('已停止')
        r.host = box ? '沙箱 · ' + box.name : p.host === 'wsl' ? 'WSL ' + (p.distro || '默认发行版') : '本机'
        r.command = cmd.display || [p.path, ...args].join(' ')
        if (source?.mode === 'gateway') r.command = r.command.replaceAll(source.target, '[网关]')
        r.version = p.version
        emit({
          kind: 'status',
          title: '启动 ' + names[agent] + ' · ' + r.host,
          detail: r.command + '\n' + cwd,
          at: Date.now(),
        })
        job = launch(cmd, prompt, emit)
      }
      this.db.setRun(r)
      task.stop = job.cancel
      result = await job.result
      if (session && s.kind === 'read' && result.status === 'success' && !session.complete()) {
        result = {
          status: 'error',
          text: '',
          error:
            '本轮未读全匹配 MCP 规则的资料，研读已暂停。请检查授权和读取规则，或在需求资料中保存正文后重试。',
        }
      }
      if (verifiedTree && result.status === 'success' && (await this.verifyIssueTree(w)) !== verifiedTree)
        throw Error('集成验证期间代码已变化，请基于最新代码重新验证。')
      if (reviewed && s.space && result.status === 'success') {
        const patch = await this.storage().preview(w.root, s.space)
        if (patch.digest !== reviewed) throw Error('审查期间隔离区发生变化，请重新审查')
        emit({
          kind: 'status',
          title: '锁定本次审查差异 · ' + patch.files.length + ' 个文件',
          detail: patch.digest,
          at: Date.now(),
        })
      }
    } catch (err) {
      result = { status: 'error', text: '', error: cleanLog(message(err)) }
    } finally {
      session?.close()
      dispose?.()
    }
    if (baseline && !this.closed) {
      try {
        const files = changes(baseline, await workingTree(cwd))
        emit({
          kind: 'git',
          title: 'Git 工作区 · ' + files.length + ' 个文件发生变化',
          at: Date.now(),
          files,
          detail: files.length
            ? files.map(f => (f.before || '干净') + ' → ' + (f.after || '干净') + '  ' + f.path).join('\n')
            : '未发现 Git 可见的文件变化，不包含忽略项。',
        })
      } catch {
        emit({ kind: 'warning', title: '未能获取结束时的 Git 状态，请手动核对项目', at: Date.now() })
      }
    }
    if (task.cancelled)
      result = {
        status: 'cancelled',
        text: '',
        error: '已请求停止，未确认本次结果。再次执行前请检查工作区。',
      }
    if (!this.active.has(r.id)) return
    this.active.delete(r.id)
    const latest = this.db.active(w.id)
    if (task.consulting) {
      const q = latest.exchanges?.find(item => item.id === r.id)
      if (q) {
        q.status = result.status
        q.error = result.error
        q.reply = result.text
        const source = node(latest, q.from)
        if (task.consultFor && source.runId === r.id) {
          source.runId = undefined
          source.status = 'waiting'
          source.updated = Date.now()
        }
        latest.updated = Date.now()
        notice(node(latest, q.from), '协作 · ' + q.toTitle + (q.status === 'success' ? ' 已回复' : ' 未完成'))
      }
    } else {
      settle(latest, s.id, r.id, result, r.evidence)
      if (verifiedTree) {
        const checked = node(latest, s.id)
        const revision = checked.revisions.at(-1)
        if (checked.status === 'done' && revision?.runId === r.id) revision.releaseTree = verifiedTree
      }
      if (reviewed && node(latest, s.id).status === 'done') node(latest, s.id).reviewed = reviewed
    }
    if (latest.exchanges?.at(-1)?.id === r.id && latest.exchanges.at(-1)?.revision)
      latest.exchanges.at(-1)!.model = r.model
    r.status = result.status
    r.end = Date.now()
    r.error = result.error
    emit({
      kind: r.status === 'error' ? 'error' : 'status',
      at: r.end,
      title: r.status === 'success' ? '收到最终答复' : r.status === 'cancelled' ? '已停止' : '执行失败',
      detail: r.error,
    })
    this.db.finish(latest, r)
    if (
      task.mayInvestigate &&
      !this.closed &&
      !task.cancelled &&
      result.status === 'success' &&
      latest.autoResolve &&
      (!task.scheduled || latest.auto)
    ) {
      const current = node(latest, task.id)
      const reason = pendingReason(current)
      if (
        (reason?.kind === 'technical' || reason?.kind === 'upstream') &&
        current.revisions.at(-1)?.runId === (task.consultFor ?? r.id) &&
        (!isWrite(current) || latest.writeAllowed) &&
        current.kind !== 'review'
      ) {
        try {
          const request = !task.consultFor && consultationRequest(latest, current)
          if (request) this.askPeer(latest.id, current.id, request.to, request.question, false, request.run)
          else this.executeNode(latest.id, current.id, '', task.consultFor ?? r.id)
        } catch (err) {
          notice(current, '未启动自动排查 · ' + message(err))
          this.db.save(latest)
        }
      }
    }
    this.refresh(w.id)
    this.tick()
  }
  stop(flow: string, id?: string, runId?: string) {
    const w = this.db.active(flow)
    w.auto = false
    this.queued.delete(flow)
    this.vetoRetries(flow)
    this.db.save(w)
    for (const [run, task] of this.active)
      if (task.flow === flow && (!id || task.id === id) && (!runId || run === runId)) {
        task.cancelled = true
        task.stop?.()
      }
    this.refresh(flow)
  }
  delete(id: string, discussion = false) {
    this.editable(id)
    const w = this.db.get(id)
    if (w.issue) throw Error('此需求已关联 GitHub Issue，请使用归档保留关联。')
    if (!!w.issueRoom !== discussion) throw Error('请在 Issue 工作台管理讨论。')
    this.db.delete(id)
    this.queued.delete(id)
    this.refresh()
  }
  shutdown() {
    this.closed = true
    this.queued.clear()
    for (const task of this.active.values()) {
      task.cancelled = true
      task.stop?.()
    }
  }
  dispose() {
    this.shutdown()
    this.active.clear()
  }
}
