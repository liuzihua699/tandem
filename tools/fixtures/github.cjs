// Offline gh api fixture. Emulates the CLI boundary and keeps every request in the isolated test profile.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const assert = require('node:assert/strict')
const args = process.argv.slice(2)
assert.equal(process.env.TANDEM_TEST_HIDDEN, '1')
assert.deepEqual(args.slice(0, 4), ['api', '--hostname', 'github.com', '--method'])
const [method, url] = args.slice(4, 6)
const file = path.join(__dirname, 'github.json')
const requests = path.join(__dirname, 'requests.log')
const state = JSON.parse(fs.readFileSync(file, 'utf8'))
const input = method === 'POST' ? JSON.parse(fs.readFileSync(0, 'utf8')) : undefined
fs.appendFileSync(requests, JSON.stringify({ method, url, input }) + '\n')
if (state.offline) {
  console.error('gh auth login')
  process.exit(1)
}
const repo = {
  id: 1495226718,
  full_name: 'liuzihua699/tandem',
  default_branch: 'main',
  has_issues: true,
  archived: false,
  permissions: { push: !state.readOnly },
}
const user = { id: 7, login: 'tandem-dev' }
const base = 'repos/' + repo.full_name
function write(response) {
  fs.writeFileSync(file, JSON.stringify(state))
  return response
}
function api() {
  if (url === 'user') return user
  if (url === base) return repo
  assert.ok(url.startsWith(base + '/'))
  const tail = url.slice(base.length)
  if (method === 'GET') {
    if (tail.startsWith('/issues?')) {
      assert.ok(args.includes('--paginate') && args.includes('--slurp'))
      return [state.items, [{ number: 95, pull_request: {} }]]
    }
    if (tail.startsWith('/pulls?')) return state.pr ? [state.pr] : []
    if (tail === '/pulls/43') {
      state.pr.head.sha = execFileSync(
        'git',
        ['--git-dir=' + path.join(__dirname, 'test-upstream.git'), 'rev-parse', state.pr.head.ref],
        { encoding: 'utf8', windowsHide: true },
      ).trim()
      return write(state.pr)
    }
    if (tail.startsWith('/issues/'))
      return state.items.find(item => item.number === Number(tail.split('/')[2]))
  }
  assert.equal(method, 'POST')
  assert.deepEqual(args.slice(-2), ['--input', '-'])
  if (tail === '/issues') {
    const issue = {
      ...input,
      state: 'open',
      number: 42,
      assignees: [],
      labels: [],
      user,
      updated_at: new Date().toISOString(),
    }
    state.items.unshift(issue)
    return write(issue)
  }
  if (tail === '/issues/42/assignees') {
    assert.deepEqual(input.assignees, [user.login])
    const issue = state.items.find(i => i.number === 42)
    issue.assignees = [user]
    return write(issue)
  }
  if (tail === '/pulls') {
    assert.equal(input.head, 'codex/issue-42')
    assert.equal(input.base, 'main')
    assert.ok(input.draft && input.body.endsWith('Closes #42'))
    const sha = execFileSync(
      'git',
      ['--git-dir=' + path.join(__dirname, 'test-upstream.git'), 'rev-parse', input.head],
      { encoding: 'utf8', windowsHide: true },
    ).trim()
    state.pr = {
      ...input,
      number: 43,
      state: 'open',
      head: { repo, ref: input.head, sha },
      base: { repo, ref: input.base },
    }
    return write(state.pr)
  }
  throw Error('Unexpected request')
}
console.log(JSON.stringify(api()))
