import { existsSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { spawn } from 'node:child_process'
import { releaseSetting, releaseMarker } from '../shared/version.ts'
import { z } from 'zod'
import {
  issueBranch,
  checkPullText,
  type PullIntent,
  type PullInfo,
  repository,
  marker,
  publicText,
  proposalSchema,
  type Issue,
  type Viewer,
  type Proposal,
} from '../shared/issues.ts'

export type ApiCall = { path: string; method: 'GET' | 'POST'; input?: object; pages?: boolean }
type Call = (request: ApiCall) => Promise<unknown>
const repo = 'repos/' + repository
const number = z.number().int().positive().safe()
const login = z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}$/i)
const user = z.object({ login, id: number })
const info = z.object({
  id: z.literal(1495226718),
  full_name: z.literal(repository),
  default_branch: z.literal('main'),
  has_issues: z.literal(true),
  archived: z.literal(false),
  permissions: z.object({ push: z.boolean() }),
})
const labels = z
  .array(z.object({ name: z.string() }).or(z.string()))
  .transform(rows => rows.map(l => (typeof l === 'string' ? l : l.name)))
const issue = z
  .object({
    number,
    title: z.string(),
    body: z.string().nullish(),
    state: z.enum(['open', 'closed']),
    user: z.object({ login: z.string() }).nullable(),
    assignees: z.array(z.object({ login: z.string() })),
    labels,
    updated_at: z.string(),
    pull_request: z.never().optional(),
  })
  .transform((raw): Issue => ({
    number: raw.number,
    title: raw.title,
    body: raw.body ?? '',
    state: raw.state,
    author: raw.user?.login || 'ghost',
    assignees: raw.assignees.map(a => a.login),
    labels: raw.labels,
    updated: raw.updated_at,
  }))
const project = z.object({ full_name: z.literal(repository) })
const pull = z.object({
  labels: labels.default([]),
  number,
  state: z.enum(['closed', 'open']),
  draft: z.boolean().optional(),
  merged_at: z.string().nullish(),
  body: z.string().nullish(),
  head: z.object({ ref: z.string(), sha: z.string().regex(/^[a-f0-9]{40}$/), repo: project }),
  base: z.object({ ref: z.literal('main'), repo: project }),
})
function pullInfo(data: z.infer<typeof pull>, n: number): PullInfo {
  if (data.head.ref !== issueBranch(n)) throw Error('PR 分支不匹配，请核对仓库。')
  const policy: Pick<PullInfo, 'release' | 'releaseError'> = {}
  try {
    policy.release = releaseSetting(data.labels, data.body ?? '')
  } catch (error) {
    policy.releaseError = (error as Error).message
  }
  return {
    ...policy,
    number: data.number,
    sha: data.head.sha,
    state: data.merged_at ? 'merged' : data.state === 'closed' ? 'closed' : data.draft ? 'draft' : 'open',
  }
}
function decode<T>(schema: z.ZodType<T>, value: unknown) {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw Error('GitHub 返回的数据不符合预期，请检查仓库与访问权限后再同步。')
  return parsed.data
}

export function findGh() {
  return (process.env.PATH || '')
    .split(delimiter)
    .map(p => p.replace(/^"|"$/g, ''))
    .filter(isAbsolute)
    .map(p => join(p, process.platform === 'win32' ? 'gh.exe' : 'gh'))
    .find(existsSync)
}
// Only the main process constructs these requests. User and model text goes to stdin, never into flags.
export function cliAPI(executable = findGh(), prefix: string[] = []): Call {
  return async ({ method, path, input, pages }) => {
    if (!executable) throw Error('未检测到 GitHub CLI。安装 gh，登录 github.com 后重启 Tandem。')
    const args = [...prefix, 'api', '--hostname', 'github.com', '--method', method, path]
    if (pages) args.push('--paginate', '--slurp')
    if (input) args.push('--input', '-')
    const env = {
      ...process.env,
      GH_PROMPT_DISABLED: '1',
      GH_PAGER: 'cat',
      NO_COLOR: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
      GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
    }
    return new Promise((resolve, reject) => {
      const child = spawn(executable, args, {
        env,
        windowsHide: true,
        shell: false,
        timeout: pages ? 90000 : 40000,
      })
      const chunks: Buffer[] = []
      let total = 0,
        detail = ''
      child.on('error', () => reject(Error('无法启动 GitHub CLI，请检查 gh 的安装和路径。')))
      child.stdout.on('data', (part: Buffer) => {
        total += part.length
        if (total > 24 * 1024 * 1024) {
          child.kill()
          reject(Error('GitHub 数据量过大，本次未覆盖本地记录。'))
          return
        }
        chunks.push(part)
      })
      child.stderr.on('data', data => {
        if (detail.length < 3000) detail += data.toString()
      })
      child.stdin.on('error', () => {})
      child.stdin.end(input ? JSON.stringify(input) : undefined)
      child.on('close', code => {
        if (code !== 0) {
          const hint = /auth login|401|not logged in|authentication required/i.test(detail)
            ? '请先在终端运行 gh auth login --hostname github.com，再同步。'
            : /403|forbidden|rate limit/i.test(detail)
              ? 'GitHub 拒绝了操作，请核对账号权限或稍后再试。'
              : /404/.test(detail)
                ? 'GitHub 未找到记录，请核对仓库权限和 Issue 状态。'
                : /422/.test(detail)
                  ? 'GitHub 未接受此操作，请核对内容并重新同步。'
                  : 'GitHub 请求失败或超时，请检查网络和登录状态。'
          reject(Error(hint))
          return
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch {
          reject(Error('GitHub 未返回有效数据，请重新同步。'))
        }
      })
    })
  }
}
export class GitHub {
  private api: Call
  constructor(api: Call = cliAPI()) {
    this.api = api
  }
  private get(path: string, pages = false) {
    return this.api({ path, method: 'GET', pages })
  }
  async viewer(): Promise<Viewer> {
    const [u, r] = await Promise.all([this.get('user'), this.get(repo)])
    const who = decode(user, u),
      target = info.safeParse(r)
    if (!target.success)
      throw Error('请核对仓库 ' + repository + ' 是否已启用 Issues，默认分支为 main，且尚未归档。')
    return { ...who, base: target.data.default_branch, write: target.data.permissions.push }
  }
  async list() {
    const viewer = await this.viewer()
    const pages = await this.get(repo + '/issues?state=all&sort=updated&direction=desc&per_page=100', true)
    if (!Array.isArray(pages) || pages.some(p => !Array.isArray(p)))
      throw Error('GitHub 工单列表不完整，请再次同步。')
    const items = new Map<number, Issue>()
    for (const row of pages.flat()) {
      if (row?.pull_request) continue
      const i = decode(issue, row)
      if (!items.has(i.number)) items.set(i.number, i)
    }
    return { viewer, items: [...items.values()] }
  }
  async checkViewer(expected: Viewer, write = true) {
    const who = await this.viewer()
    if (who.id !== expected.id || who.login !== expected.login)
      throw Error('GitHub 账号已切换。请重新同步，再确认操作。')
    if (write && !who.write) throw Error('当前账号需要仓库写入权限才能认领或提交 PR。')
    return who
  }
  async current(expected: Issue, owner?: string) {
    const record = decode(issue, await this.get(repo + '/issues/' + number.parse(expected.number)))
    if (record.number !== expected.number || record.title !== expected.title || record.body !== expected.body)
      throw Error('Issue 内容已更新，请同步并重新核对。')
    if (record.state === 'closed') throw Error('Issue 已关闭，请先同步。')
    if (owner && !record.assignees.includes(owner)) throw Error('你已不在负责人列表中，请先在 GitHub 核对。')
    return record
  }
  async assign(expected: Viewer, work: Issue) {
    const who = await this.checkViewer(expected)
    const fresh = await this.current(work)
    if (fresh.assignees.includes(who.login)) return fresh
    if (fresh.assignees.length) throw Error('已有其他负责人，未修改分配。')
    const assigned = decode(
      issue,
      await this.api({
        path: repo + '/issues/' + fresh.number + '/assignees',
        method: 'POST',
        input: { assignees: [who.login] },
      }),
    )
    if (assigned.number !== work.number || !assigned.assignees.includes(who.login))
      throw Error('GitHub 未确认认领，请同步检查负责人和权限。')
    if (assigned.state !== 'open' || assigned.title !== work.title || assigned.body !== work.body)
      throw Error('认领期间 Issue 已更新，请同步后重试。')
    return assigned
  }

  async publish(expected: Viewer, proposal: Proposal, id: string, willSend?: () => void) {
    const { title, body } = proposalSchema.parse(proposal)
    publicText(title + '\n' + body)
    await this.checkViewer(expected, false)
    willSend?.()
    const result = decode(
      issue,
      await this.api({
        path: repo + '/issues',
        method: 'POST',
        input: { title, body: body + '\n\n' + marker(id) },
      }),
    )
    if (!result.body.includes(marker(id)) || result.author !== expected.login)
      throw Error('提交结果需要核对，请同步 GitHub。')
    return result
  }

  async pullStatus(n: number, pullId: number) {
    const data = decode(pull, await this.get(repo + '/pulls/' + number.parse(pullId)))
    if (data.number !== pullId) throw Error('PR 编号不匹配。')
    return pullInfo(data, n)
  }
  async findPull(n: number, expected: PullIntent) {
    const name = issueBranch(n)
    const path =
      repo + '/pulls?state=all&base=main&head=' + encodeURIComponent(repository.split('/')[0] + ':' + name)
    const list = decode(z.array(pull), await this.get(path))
    if (!list.length) return
    const prior = list.find(
      p => p.head.sha === expected.sha && p.body?.split(/\r?\n/).some(line => line.trim() === 'Closes #' + n),
    )
    if (!prior) throw Error('当前分支已有其他 PR，未重复提交。请先到 GitHub 核对。')
    return pullInfo(prior, n)
  }
  async submitPull(n: number, expected: PullIntent) {
    // 1.10.0 persisted the canonical marker inside pending PR bodies.
    // New approvals carry a separate selection; bot / user prose never sets it.
    const original = expected.body.replace(/\r\n/g, '\n')
    const legacy = expected.release ? undefined : releaseSetting([], original)
    const prefix = legacy?.source === 'marker' ? releaseMarker(legacy.level) : ''
    if (prefix && !original.startsWith(prefix)) throw Error('上次确认的 PR 发布标记不完整，请检查草稿。')
    const text = checkPullText({ title: expected.title, body: original.slice(prefix.length) })
    const title = text.title
    const body = (expected.release ? releaseMarker(expected.release.level) : prefix) + text.body
    const existing = await this.findPull(n, expected)
    if (existing) return existing
    const data = decode(
      pull,
      await this.api({
        method: 'POST',
        path: repo + '/pulls',
        input: {
          title,
          body: body + '\n\nCloses #' + n,
          head: issueBranch(n),
          base: 'main',
          draft: true,
        },
      }),
    )
    if (data.head.sha !== expected.sha || !data.draft)
      throw Error('GitHub 返回的版本或草稿状态异常，请先同步核对。')
    return pullInfo(data, n)
  }
}
