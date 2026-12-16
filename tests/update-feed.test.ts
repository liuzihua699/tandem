import test from 'node:test'
import assert from 'node:assert/strict'
import { signRelease } from '../tools/sign-release.ts'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { findRelease, downloadRelease, type Transport } from '../src/main/update-feed.ts'
import { zipName } from '../src/shared/release.ts'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const content = Buffer.from('example zip')
const release = {
  version: '1.10.0',
  size: content.length,
  sha256: createHash('sha256').update(content).digest('hex'),
}
const secret = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
const signature = signRelease(
  release,
  secret,
  publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
)
test('release job refuses an unrecognized signing key', () =>
  assert.throws(() => signRelease(release, secret)))
const name = zipName(release.version)
const metadata = {
  tag_name: 'v1.10.0',
  prerelease: false,
  draft: false,
  assets: [
    { name, size: content.length, digest: 'sha256:' + release.sha256 },
    { name: name + '.sig', size: 64 },
  ],
}
const signal = new AbortController().signal
function fixture(info: object, sig = signature): Transport {
  return async (url, opts) => {
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.redirect, 'manual')
    if (url === 'https://api.github.com/repos/liuzihua699/tandem/releases/latest') return Response.json(info)
    assert.equal(url, 'https://github.com/liuzihua699/tandem/releases/download/v1.10.0/' + name + '.sig')
    return new Response(new Uint8Array(sig))
  }
}
test('only signed newer stable Tandem builds from the official repo are offered', async () => {
  assert.deepEqual(await findRelease('1.9.0', fixture(metadata), signal, publicKey), release)
  for (const info of [
    { ...metadata, draft: true },
    { ...metadata, prerelease: true },
    { ...metadata, tag_name: 'v1.8.0', assets: [] },
  ])
    assert.equal(await findRelease('1.9.0', fixture(info), signal, publicKey), null)
  for (const v of ['1.10.0', '1.11.0'])
    assert.equal(await findRelease(v, fixture(metadata), signal, publicKey), null)
  await assert.rejects(findRelease('1.9.0', fixture(metadata, Buffer.alloc(64)), signal, publicKey), /签名/)
  await assert.rejects(findRelease('1.9.0', fixture(metadata), signal), /签名/)
  await assert.rejects(
    findRelease('1.9.0', fixture({ ...metadata, assets: metadata.assets.slice(0, 1) }), signal, publicKey),
  )
  await assert.rejects(
    findRelease('1.9.0', fixture({ ...metadata, tag_name: 'v2.0.0/../../' }), signal, publicKey),
  )
  await assert.rejects(
    findRelease(
      '1.9.0',
      fixture({ ...metadata, assets: [{ ...metadata.assets[0], size: 1 }, metadata.assets[1]] }),
      signal,
      publicKey,
    ),
    /签名/,
  )
})
test('reject untrusted redirect destinations and bound response sizes', async () => {
  for (const url of [
    'https://github.com.evil.invalid/',
    'http://github.com/',
    'https://user@github.com/',
    'https://github.com:9999/',
  ]) {
    let calls = 0
    const transport: Transport = async () => {
      calls++
      return Response.redirect(url, 302)
    }
    await assert.rejects(findRelease('1.9.0', transport, signal, publicKey))
    assert.equal(calls, 1)
  }
  await assert.rejects(findRelease('1.9.0', async () => new Response('x'.repeat(1100000)), signal, publicKey))
  await assert.rejects(
    findRelease('1.9.0', async () => new Response(null, { status: 403 }), signal, publicKey),
    /稍后/,
  )
})
test('stream download reports progress, rejects corrupt/truncated data and leaves no partial file', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tandem-update-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'package.zip')
  for (const wrong of ['bad', 'example zap', 'example zip extra']) {
    await assert.rejects(
      downloadRelease(
        release,
        dir,
        async () => new Response(wrong),
        signal,
        () => {},
      ),
    )
    assert.deepEqual(readdirSync(dir), [])
  }
  const progress: number[] = []
  const transport: Transport = async url =>
    url.startsWith('https://github.com/')
      ? Response.redirect('https://release-assets.githubusercontent.com/test', 302)
      : new Response(new Uint8Array(content))
  assert.equal(await downloadRelease(release, dir, transport, signal, n => progress.push(n)), path)
  assert.deepEqual(readFileSync(path), content)
  assert.equal(progress.at(-1), release.size)
  writeFileSync(path, 'broken')
  await assert.rejects(downloadRelease(release, dir, transport, AbortSignal.abort(), () => {}))
  assert.equal(readFileSync(path, 'utf8'), 'broken')
})
