import assert from 'node:assert/strict'
import test from 'node:test'
import { compareVersions, planRelease, releaseMarker, versionParts } from '../src/shared/version.ts'

test('ordinary PRs increment the patch, regardless of diff size or the word feat', () => {
  assert.deepEqual(planRelease('1.9.0', [], [], 'feat: a small improvement'), {
    base: '1.9.0',
    level: 'patch',
    version: '1.9.1',
  })
  assert.equal(planRelease('1.9.0', ['v1.8.0'], ['enhancement']).version, '1.9.1')
  assert.equal(planRelease('1.9.0', ['v1.9.9', 'v1.10.0-beta', 'v1.9.8'], []).version, '1.9.10')
})
test('workbench selection sets the level, explicit GitHub labels override it, conflicts stop release', () => {
  const body = releaseMarker('minor') + '增加桌面更新'
  assert.equal(planRelease('1.9.0', [], [], body).version, '1.10.0')
  assert.equal(planRelease('1.9.0', [], ['release:patch'], body).version, '1.9.1')
  assert.equal(planRelease('1.9.0', ['v1.10.1'], ['release:minor']).version, '1.11.0')
  assert.equal(planRelease('1.9.0', [], ['release:major']).version, '2.0.0')
  assert.equal(planRelease('1.9.0', [], [], '示例\n' + releaseMarker('major')).version, '1.9.1')
  assert.throws(() => planRelease('1.9.0', [], ['release:patch', 'release:minor']))
  assert.throws(() => planRelease('1.9.0', [], ['release:unknown']))
})
test('stable Windows version numbers are strict and compared numerically', () => {
  assert.ok(compareVersions('1.10.0', '1.9.90') > 0)
  assert.ok(compareVersions('1.10.0', '2.0.0') < 0)
  assert.equal(compareVersions('1.10.0', '1.10.0'), 0)
  for (const value of ['1.0.0-rc', '01.0.0', 'v2.0.0', '2.0', '1.0.0\n', '1.0.65536', '1.-1.1', '1..2'])
    assert.throws(() => versionParts(value), value)
  assert.throws(() => planRelease('1.2.65535', [], []))
})

import { releaseDecision } from '../tools/release-decision.ts'
test('merged releases are idempotent, ignore draft tags and never move latest backwards', () => {
  const sha = 'a'.repeat(40)
  const rows = [{ tag_name: 'v1.9.4', target_commitish: 'previous', prerelease: false, draft: false }]
  const request = { baseline: '1.9.0', sha, labels: ['release:minor'], body: '' }
  assert.deepEqual(
    releaseDecision(request, [...rows, { ...rows[0], tag_name: 'v2.0.0', prerelease: true }], () => false),
    { base: '1.9.4', level: 'minor', version: '1.10.0' },
  )
  assert.equal(
    releaseDecision(request, [{ ...rows[0], target_commitish: sha }], () => false),
    null,
  )
  assert.equal(
    releaseDecision(request, rows, () => true),
    null,
  )
  assert.deepEqual(
    releaseDecision(
      request,
      [...rows, { ...rows[0], tag_name: 'v1.10.0', draft: true, target_commitish: sha }],
      () => false,
    ),
    { base: '1.9.4', level: 'minor', version: '1.10.0' },
  )
  assert.throws(() =>
    releaseDecision(request, [{ ...rows[0], draft: true, tag_name: 'v1.10.0' }], () => false),
  )
})

import { writeZip } from '../tools/zip.ts'
import { unzipSync } from 'fflate'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('portable ZIP preserves UTF-8 filenames, empty files and chunked binaries under the requested root', t => {
  const root = mkdtempSync(join(tmpdir(), 'tandem-archive-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'Tandem 版本', '资料')
  mkdirSync(path, { recursive: true })
  const data = Buffer.alloc(1024 * 1024 + 233, 123)
  writeFileSync(join(path, '演示.txt'), '功能发布')
  writeFileSync(join(path, 'empty.txt'), '')
  writeFileSync(join(path, 'app.bin'), data)
  writeFileSync(join(root, 'ignore.txt'), 'private')
  const file = join(root, 'build.zip')
  writeZip(file, root, ['Tandem 版本'])
  const entries = unzipSync(readFileSync(file))
  assert.equal(Object.keys(entries).length, 3)
  assert.equal(Buffer.from(entries['Tandem 版本/资料/演示.txt']).toString(), '功能发布')
  assert.equal(entries['Tandem 版本/资料/empty.txt'].length, 0)
  assert.deepEqual(Buffer.from(entries['Tandem 版本/资料/app.bin']), data)
  assert.throws(() => writeZip(join(root, 'invalid.zip'), root, ['../outside']), /path/)
})
