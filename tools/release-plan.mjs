import { appendFileSync, readFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { releaseDecision } from './release-decision.ts'
import { releaseRepo } from '../src/shared/release.ts'

const env = process.env
const sha = env.GITHUB_SHA
const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'))
const preview = env.GITHUB_EVENT_NAME === 'pull_request'
if (
  env.GITHUB_REPOSITORY !== releaseRepo ||
  !/^[\da-f]{40}$/.test(sha) ||
  (!preview && env.GITHUB_REF !== 'refs/heads/main')
)
  throw Error('Unexpected release source')
function api(path, ...extra) {
  return JSON.parse(
    execFileSync('gh', ['api', 'repos/' + releaseRepo + path, ...extra], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    }),
  )
}
function output(key, value) {
  appendFileSync(env.GITHUB_OUTPUT, key + '=' + value + '\n')
}
function done(message) {
  console.log(message)
  appendFileSync(env.GITHUB_STEP_SUMMARY, message + '\n')
  process.exit(0)
}

// A push to main is trusted only after GitHub associates that exact resulting commit with a merge.
async function associated() {
  for (let n = 0; n < 4; n++) {
    if (n) await delay(3500)
    const pr = api('/commits/' + sha + '/pulls').find(
      p =>
        p.merged_at &&
        p.merge_commit_sha === sha &&
        p.base.ref === 'main' &&
        p.base.repo.full_name === releaseRepo,
    )
    if (pr) return api('/pulls/' + pr.number)
  }
}
const pr = preview ? event.pull_request : await associated()
if (!pr) done('没有关联到已合并 PR，跳过发布。')
if (pr.base.ref !== 'main' || pr.base.repo.full_name !== releaseRepo || !Number.isSafeInteger(pr.number))
  throw Error('Unexpected pull request')
const baseSHA = preview ? pr.base.sha : sha + '^1'
if (preview && !/^[a-f0-9]{40}$/.test(baseSHA)) throw Error('Invalid PR base')
const baseline = JSON.parse(
  execFileSync('git', ['show', baseSHA + ':package.json'], { encoding: 'utf8' }),
).version
const all = api('/releases?per_page=100', '--paginate', '--slurp').flat()
const result = releaseDecision(
  { baseline, sha, labels: pr.labels.map(l => l.name), body: pr.body ?? '' },
  all,
  tag => {
    if (preview) return false
    const check = spawnSync('git', ['merge-base', '--is-ancestor', sha, 'refs/tags/' + tag])
    if (check.status !== 0 && check.status !== 1) throw Error('Could not confirm release history')
    return check.status === 0
  },
)
if (!result) done('该提交已包含在已发布版本中，不重复发布。')
output('version', result.version)
output('level', result.level)
output('number', pr.number)
done(
  '### PR #' +
    pr.number +
    ' · ' +
    (preview ? '预计发布' : '准备发布') +
    ' v' +
    result.version +
    '\n\n' +
    result.base +
    ' → **' +
    result.version +
    '** · `' +
    result.level +
    '`' +
    '\n\n默认小改动。合并前可设置一个 `release:patch`、`release:minor` 或 `release:major` 标签覆盖工作台选择。实际版本按合并后的发布顺序计算。',
)
