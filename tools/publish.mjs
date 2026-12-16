import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { signRelease } from './sign-release.ts'
import { releaseRepo, zipName } from '../src/shared/release.ts'

const { GITHUB_SHA: sha, VERSION: version, PR_NUMBER: pr } = process.env
if (
  process.env.GITHUB_REPOSITORY !== releaseRepo ||
  process.env.GITHUB_REF !== 'refs/heads/main' ||
  !['push', 'workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME) ||
  !/^[a-f0-9]{40}$/.test(sha) ||
  !/^[1-9]\d*$/.test(pr)
)
  throw Error('Invalid publish context')
const tag = 'v' + version
const win = zipName(version)
const src = 'Tandem-' + version + '-source.zip'
const sha256 = buffer => createHash('sha256').update(buffer).digest('hex')
const hashes = new Map()
for (const name of [win, src]) {
  const bytes = readFileSync('assets/' + name)
  const digest = sha256(bytes)
  const sidecar = readFileSync('assets/' + name + '.sha256')
  if (sidecar.toString().trim() !== digest + '  ' + name) throw Error('Wrong checksum for ' + name)
  hashes.set(name, digest)
  hashes.set(name + '.sha256', sha256(sidecar))
  if (name === win) {
    const signature = signRelease(
      { version, sha256: digest, size: bytes.length },
      process.env.TANDEM_RELEASE_SIGNING_KEY,
    )
    delete process.env.TANDEM_RELEASE_SIGNING_KEY
    writeFileSync('assets/' + name + '.sig', signature, { flag: 'wx' })
    hashes.set(name + '.sig', sha256(signature))
  }
}

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
const api = (path, ...args) => JSON.parse(gh('api', 'repos/' + releaseRepo + path, ...args))
const releases = api('/releases?per_page=100', '--paginate', '--slurp').flat()
const marker = '<!-- tandem-publish:' + sha + ' -->'
const existing = releases.find(r => r.tag_name === tag)
if (existing) {
  if (existing.target_commitish !== sha || !existing.body?.includes(marker) || existing.prerelease)
    throw Error('Refusing to replace an unrelated release')
  if (!existing.draft) {
    console.log('Already published ' + tag)
    process.exit(0)
  }
} else {
  // Never adopt an existing, manually pushed tag.
  if (api('/git/matching-refs/tags/' + tag).some(t => t.ref === 'refs/tags/' + tag))
    throw Error('Tag is already in use')
  gh(
    'release',
    'create',
    tag,
    '--repo',
    releaseRepo,
    '--draft',
    '--target',
    sha,
    '--title',
    'Tandem ' + version,
    '--notes',
    '本次更新来自 #' +
      pr +
      '。\n\nWindows x64 首次安装请完整解压 ' +
      win +
      '，打开 Tandem.exe。已有 1.10 或更新版本可在「设置 → 通用」中升级。\n\n' +
      marker,
  )
}
gh(
  'release',
  'upload',
  tag,
  ...Array.from(hashes.keys(), n => 'assets/' + n),
  '--repo',
  releaseRepo,
  '--clobber',
)
const draft = api('/releases?per_page=100', '--paginate', '--slurp')
  .flat()
  .find(r => r.tag_name === tag)
if (
  !draft?.draft ||
  draft.target_commitish !== sha ||
  draft.assets.length !== hashes.size ||
  [...hashes].some(
    ([name, digest]) =>
      !draft.assets.some(a => a.name === name && a.state === 'uploaded' && a.digest === 'sha256:' + digest),
  )
)
  throw Error('Uploaded files did not match the release build. Draft retained.')
gh('release', 'edit', tag, '--repo', releaseRepo, '--draft=false', '--latest')
const published = api('/releases/tags/' + tag)
if (published.draft || published.prerelease || published.target_commitish !== sha)
  throw Error('Release was not published')
console.log(published.html_url)
