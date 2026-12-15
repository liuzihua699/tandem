import type { Records } from '../shared/issues.ts'
import { usageForRun } from './agents/usage.ts'
import type { UsageRow } from '../shared/usage.ts'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  Workflow,
  Summary,
  RunInfo,
  Run,
  Trace,
  Settings,
  Blueprint,
  TemplateInfo,
} from '../shared/types.ts'
import { builtin, defaultId, parseTemplate, templateInfo } from '../shared/templates.ts'
import { defaults, settingsSchema } from '../shared/types.ts'
import { notice, summary, isManual } from '../shared/workflow.ts'
import { bindNode, resolvedBot } from '../shared/bots.ts'

const interrupted = '上次退出时仍在运行，实际结果未知。请先核对工作区再重试。'
const decode = <T>(s: unknown): T => JSON.parse(String(s))
export class Store {
  private db: DatabaseSync
  private meters = new Map<string, ReturnType<typeof usageForRun>>()
  // Old summaries counted individual execution steps. Recompute them from the
  // workflows already loaded at startup, leaving persisted user data untouched.
  private readonly loadedPlans = new Map<string, Summary>()
  private readonly fixtures: boolean
  constructor(path: string, options: { fixtures?: boolean } = {}) {
    this.fixtures = !!options.fixtures
    this.db = new DatabaseSync(path)
    // Older clients cannot distinguish private Issue discussions from normal chats. Include the WAL in the backup.
    const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version || 0)
    if (version > 6) throw Error('本机数据来自更新版本的 Tandem，请使用新版打开。')
    if (
      path !== ':memory:' &&
      this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='flows'").get() &&
      version < 6
    ) {
      const backups = join(dirname(path), 'backups')
      mkdirSync(backups, { recursive: true })
      this.db
        .prepare('VACUUM INTO ?')
        .run(
          join(
            backups,
            (version < 4 ? 'studio-before-1.4-' : version < 5 ? 'studio-before-1.8-' : 'studio-before-1.9-') +
              Date.now() +
              '.sqlite',
          ),
        )
    }
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=4000;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS configs (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS templates (id TEXT PRIMARY KEY, updated INTEGER, summary TEXT, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS flows (id TEXT PRIMARY KEY, updated INTEGER, summary TEXT, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, flow TEXT REFERENCES flows(id) ON DELETE CASCADE,
       started INTEGER, data TEXT NOT NULL, prompt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS traces (num INTEGER PRIMARY KEY, run TEXT REFERENCES runs(id) ON DELETE CASCADE, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS run_lookup ON runs(flow,started);
      CREATE INDEX IF NOT EXISTS trace_lookup ON traces(run,num);
      CREATE INDEX IF NOT EXISTS usage_lookup ON traces(run,num)
        WHERE json_valid(data) AND json_extract(data,'$.kind')='usage';
    `)
    if (version < 6)
      this.atomic(() => {
        if (version < 3) {
          const settings = this.settings
          if (this.option('settings'))
            this.settings = { ...settings, bots: settings.bots.map(b => resolvedBot(settings, b)) }
          for (const row of this.db.prepare('SELECT data FROM flows').all()) {
            const flow = decode<Workflow>(row.data)
            for (const s of flow.steps) {
              if (flow.chat || isManual(s)) {
                if (!s.merge) s.agent = s.bot?.agent ?? s.agent ?? flow.agent ?? settings.defaultAgent
              } else bindNode(s, settings, s, flow.agent)
            }
            delete flow.agent
            this.save(flow)
          }
        }
        this.db.exec('PRAGMA user_version=6')
      })
    for (const info of this.list()) {
      // Archived work has no running jobs or active permissions to reset at startup.
      if (info.archivedAt) continue
      const w = this.get(info.id)
      if (w.tickets.length) this.loadedPlans.set(w.id, summary(w))
      if (!w.writeAllowed && !w.auto && !info.running) continue
      w.writeAllowed = false
      w.auto = false
      this.atomic(() => {
        for (const n of w.steps)
          if (n.status === 'running') {
            if (n.runId) {
              const run = this.meta(n.runId)
              run.status = 'cancelled'
              run.end = Date.now()
              run.error = interrupted
              this.setRun(run)
              this.append(run.id, { kind: 'warning', title: interrupted, at: Date.now() })
            }
            n.status = 'cancelled'
            n.runId = undefined
            n.lastError = interrupted
            notice(n, interrupted)
          }
        for (const q of w.exchanges ?? [])
          if (q.status === 'running') {
            q.status = 'cancelled'
            q.error = interrupted
            const run = this.meta(q.id)
            this.setRun({ ...run, end: Date.now(), error: interrupted, status: 'cancelled' })
            this.append(q.id, { kind: 'warning', title: interrupted, at: Date.now() })
          }
        this.save(w)
      })
    }
  }
  close() {
    this.db.close()
  }
  private atomic(fn: () => void) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      fn()
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  private option(key: string) {
    return this.db.prepare('SELECT data FROM configs WHERE id=?').get(key)?.data as string | undefined
  }
  private setOption(key: string, data: string) {
    this.db.prepare('INSERT OR REPLACE INTO configs (id,data) VALUES (?,?)').run(key, data)
  }
  get settings(): Settings {
    const raw = this.option('settings')
    if (!raw) return structuredClone(defaults)
    const data = JSON.parse(raw)
    // 1.4.1 opted in to a fixed document reader. Never convert that into access to arbitrary tools.
    const old = new Set<string>(Array.isArray(data.dingTalkSandboxes) ? data.dingTalkSandboxes : [])
    const bindings = Array.isArray(data.mcpBindings) ? data.mcpBindings : []
    for (const box of data.sandboxes ?? []) {
      const row = bindings.find((b: { id: string }) => b.id === box.id)
      if (row?.grants?.length) box.grants = row.grants
      if (old.has(box.id) || row?.reviewMcp) box.reviewMcp = true
    }
    return settingsSchema.parse(data)
  }
  set settings(s: Settings) {
    // Keep legacy strict sandbox objects readable and store references only, never service credentials.
    const mcpBindings = s.sandboxes
      .filter(b => b.grants?.length || b.reviewMcp)
      .map(({ id, grants, reviewMcp }) => ({ id, grants, reviewMcp }))
    const sandboxes = s.sandboxes.map(b => ({ ...b, grants: undefined, reviewMcp: undefined }))
    this.setOption(
      'settings',
      JSON.stringify({ ...s, sandboxes, mcpBindings: mcpBindings.length ? mcpBindings : undefined }),
    )
  }
  ciphertext(id: string) {
    return this.option('gateway/' + id)
  }
  saveSettings(s: Settings, enrollment?: { id: string; sealed: string }) {
    this.atomic(() => {
      for (const old of this.settings.sources) {
        if (!s.sources.some(src => src.id === old.id))
          this.db.prepare('DELETE FROM configs WHERE id=?').run('gateway/' + old.id)
      }
      if (enrollment) this.setOption('gateway/' + enrollment.id, enrollment.sealed)
      this.settings = s
    })
  }
  issueRecords(): Records {
    const raw = this.option('developer')
    return raw ? decode<Records>(raw) : { items: [], discussions: [], links: [] }
  }
  saveIssues(data: Records, demand?: Workflow) {
    this.atomic(() => {
      if (demand) this.save(demand)
      this.setOption('developer', JSON.stringify(data))
    })
  }
  get last() {
    return this.option('last')
  }
  set last(id: string | undefined) {
    this.setOption('last', id || '')
  }
  get defaultTemplate() {
    return this.option('template') || defaultId
  }
  set defaultTemplate(id: string) {
    this.template(id)
    this.setOption('template', id)
  }
  templates(): TemplateInfo[] {
    return this.db
      .prepare('SELECT summary FROM templates ORDER BY updated DESC,rowid DESC')
      .all()
      .map(r => decode<TemplateInfo>(r.summary))
  }
  template(id: string): Blueprint {
    const fixed = builtin(id)
    if (fixed) return fixed
    const row = this.db.prepare('SELECT data FROM templates WHERE id=?').get(id)
    if (!row) throw Error('模板不存在，请重新选择')
    return parseTemplate(decode(row.data))
  }
  saveTemplate(raw: Blueprint, replace?: string) {
    if (replace) {
      if (builtin(replace)) throw Error('内置模板不可覆盖，请另存一份')
      this.template(replace)
    }
    const data = parseTemplate(raw)
    const id = replace || crypto.randomUUID()
    const updated = Date.now()
    this.db
      .prepare('INSERT OR REPLACE INTO templates (id,updated,summary,data) VALUES (?,?,?,?)')
      .run(id, updated, JSON.stringify(templateInfo(id, data, updated)), JSON.stringify(data))
    return id
  }
  deleteTemplate(id: string) {
    if (builtin(id)) throw Error('内置模板不可移除')
    this.atomic(() => {
      if (this.defaultTemplate === id) this.defaultTemplate = defaultId
      this.db.prepare('DELETE FROM templates WHERE id=?').run(id)
    })
  }
  list(): Summary[] {
    return this.db
      .prepare('SELECT summary FROM flows ORDER BY updated DESC')
      .all()
      .map(r => decode<Summary>(r.summary))
      .filter(item => this.fixtures || !item.demo)
      .map(item => this.loadedPlans.get(item.id) ?? item)
  }
  get(id: string): Workflow {
    const raw = this.db.prepare('SELECT data FROM flows WHERE id=?').get(id)
    if (!raw) throw Error('工作流不存在')
    return decode(raw.data)
  }
  active(id: string): Workflow {
    const w = this.get(id)
    if (w.demo && !this.fixtures) throw Error('旧版演练和编排草稿已停用')
    if (w.archivedAt) throw Error('已归档，请先恢复再操作')
    return w
  }
  save(w: Workflow) {
    this.db
      .prepare(
        'INSERT INTO flows (id,updated,summary,data) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated, summary=excluded.summary, data=excluded.data',
      )
      .run(w.id, w.updated, JSON.stringify(summary(w)), JSON.stringify(w))
    this.loadedPlans.delete(w.id)
  }
  delete(id: string) {
    if (summary(this.active(id)).running) throw Error('请先停止这个流程的运行任务')
    this.db.prepare('DELETE FROM flows WHERE id=?').run(id)
    this.loadedPlans.delete(id)
    this.meters.clear()
  }
  transfer(source: Workflow, destination: Workflow) {
    this.atomic(() => {
      this.save(source)
      if (source.id !== destination.id) this.save(destination)
    })
  }
  start(w: Workflow, r: RunInfo, prompt: string) {
    this.atomic(() => {
      this.save(w)
      this.db
        .prepare('INSERT INTO runs(id,flow,started,data,prompt) VALUES(?,?,?,?,?)')
        .run(r.id, r.flow, r.start, JSON.stringify(r), prompt)
    })
  }
  setRun(r: RunInfo) {
    this.db.prepare('UPDATE runs SET data=? WHERE id=?').run(JSON.stringify(r), r.id)
  }
  finish(w: Workflow, r: RunInfo) {
    this.atomic(() => {
      this.save(w)
      this.setRun(r)
    })
  }
  append(id: string, event: Trace) {
    this.db.prepare('INSERT INTO traces(run,data) VALUES(?,?)').run(id, JSON.stringify(event))
    if (event.kind === 'usage') this.meters.delete(id)
  }
  // No prompts, commands, paths, sessions or tool results cross this IPC boundary.
  usage(flow?: string): UsageRow[] {
    const byFlow = new Map(
      this.list()
        .filter(s => !s.demo)
        .map(s => [s.id, s]),
    )
    const events = this.db.prepare(
      "SELECT data FROM traces INDEXED BY usage_lookup WHERE run=? AND json_valid(data) AND json_extract(data,'$.kind')='usage' ORDER BY num",
    )
    const records = flow
      ? this.runs(flow)
      : this.db
          .prepare('SELECT data FROM runs ORDER BY started DESC,rowid DESC')
          .all()
          .map(r => decode<RunInfo>(r.data))
    return records.flatMap<UsageRow>(r => {
      const item = byFlow.get(r.flow)
      if (!item || r.agent === 'demo') return []
      let usage = this.meters.get(r.id)
      if (!usage) {
        usage = usageForRun(
          r.agent,
          events.all(r.id).map(t => decode<Trace>(t.data)),
        )
        this.meters.set(r.id, usage)
      }
      const { reportedModel, ...meter } = usage
      return [
        {
          id: r.id,
          flow: r.flow,
          node: r.node,
          title: r.title,
          agent: r.agent,
          model: reportedModel || r.model || '',
          sourceName: r.sourceName,
          sourceId: r.sourceId,
          sandbox: r.sandbox,
          name: item.name,
          chat: !!item.chat,
          start: r.start,
          // A recovery timestamp records when the app reopened, not when the previous process stopped.
          end: r.error === interrupted ? undefined : r.end,
          status: r.status,
          ...meter,
        },
      ]
    })
  }
  runs(flow: string): RunInfo[] {
    return this.db
      .prepare('SELECT data FROM runs WHERE flow=? ORDER BY started DESC,rowid DESC')
      .all(flow)
      .map(r => decode<RunInfo>(r.data))
  }
  meta(id: string): RunInfo {
    const raw = this.db.prepare('SELECT data FROM runs WHERE id=?').get(id)
    if (!raw) throw Error('未找到这次运行')
    return decode(raw.data)
  }
  detail(id: string): Run {
    const raw = this.db.prepare('SELECT data,prompt FROM runs WHERE id=?').get(id)
    if (!raw) throw Error('未找到这次运行')
    return {
      ...decode<RunInfo>(raw.data),
      prompt: String(raw.prompt),
      events: this.db
        .prepare('SELECT data FROM traces WHERE run=? ORDER BY num')
        .all(id)
        .map(r => decode<Trace>(r.data)),
    }
  }
}
