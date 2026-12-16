import { createHash, createPublicKey, verify } from 'node:crypto'
import { open, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  releaseKey,
  releaseRepo,
  releaseURL,
  signedPayload,
  zipName,
  type Release,
} from '../shared/release.ts'
import { compareVersions } from '../shared/version.ts'

export type Transport = (url: string, init: RequestInit) => Promise<Response>
const hosts = new Set([
  'api.github.com',
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
])
const officialKey = createPublicKey({ key: Buffer.from(releaseKey, 'base64'), type: 'spki', format: 'der' })
const metadata = z.object({
  tag_name: z.string().startsWith('v'),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(z.object({ name: z.string(), size: z.number().int(), digest: z.string().nullish() })),
})

async function stream(
  start: string,
  limit: number,
  fetch: Transport,
  signal: AbortSignal,
  consume: (bytes: Uint8Array) => Promise<void>,
) {
  let url = new URL(start)
  for (let hops = 0; hops < 5; hops++) {
    signal.throwIfAborted()
    if (url.protocol !== 'https:' || !hosts.has(url.hostname) || url.port || url.username || url.password)
      throw Error('下载地址不属于 GitHub，已停止更新。')
    const response = await fetch(url.href, {
      signal,
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store',
      headers: {
        'User-Agent': 'Tandem-Updater',
        Accept:
          url.hostname === 'api.github.com' ? 'application/vnd.github+json' : 'application/octet-stream',
      },
    })
    const location = response.headers.get('location')
    if (location && [301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel()
      url = new URL(location, url)
      continue
    }
    if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel()
      if (response.status === 403 || response.status === 429)
        throw Error('GitHub 限制了检查频率，请稍后重试。')
      throw Error('无法获取更新文件，请稍后重试。')
    }
    let received = 0
    const reader = response.body.getReader()
    try {
      while (true) {
        signal.throwIfAborted()
        const { done, value } = await reader.read()
        if (done) return
        received += value.byteLength
        if (received > limit) throw Error('更新文件大小异常，已停止下载。')
        await consume(value)
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
  }
  throw Error('更新地址重定向过多。')
}

async function smallFile(url: string, limit: number, fetch: Transport, signal: AbortSignal) {
  const chunks: Uint8Array[] = []
  await stream(url, limit, fetch, signal, async b => {
    chunks.push(b)
  })
  return Buffer.concat(chunks)
}

function asset(version: string) {
  return releaseURL + '/download/v' + version + '/' + zipName(version)
}
export async function findRelease(
  current: string,
  fetch: Transport,
  signal: AbortSignal,
  key = officialKey,
): Promise<Release | null> {
  const url = 'https://api.github.com/repos/' + releaseRepo + '/releases/latest'
  const data = metadata.safeParse(
    JSON.parse((await smallFile(url, 1024 * 1024, fetch, signal)).toString('utf8')),
  )
  if (!data.success) throw Error('无法识别 GitHub 发布信息。')
  const release = data.data
  if (release.draft || release.prerelease) return null
  const version = release.tag_name.slice(1)
  if (compareVersions(version, current) <= 0) return null
  const name = zipName(version)
  const zip = release.assets.find(a => a.name === name)
  const sig = release.assets.find(a => a.name === name + '.sig')
  if (
    !zip ||
    zip.size <= 0 ||
    zip.size > 512 * 1024 * 1024 ||
    !zip.digest?.match(/^sha256:[a-f0-9]{64}$/) ||
    sig?.size !== 64
  )
    throw Error('正式版缺少有效的 Windows 更新包或签名，请稍后重试。')
  const info = { version, size: zip.size, sha256: zip.digest.slice(7) }
  const signature = await smallFile(asset(version) + '.sig', 64, fetch, signal)
  if (!verify(null, signedPayload(info), key, signature)) throw Error('发布签名校验失败，已阻止更新。')
  return info
}

export async function downloadRelease(
  info: Release,
  dir: string,
  fetch: Transport,
  signal: AbortSignal,
  progress: (bytes: number) => void,
) {
  const target = join(dir, 'package.zip')
  const part = target + '.part'
  const hash = createHash('sha256')
  let received = 0
  signal.throwIfAborted()
  const file = await open(part, 'wx')
  try {
    try {
      await stream(asset(info.version), info.size, fetch, signal, async bytes => {
        await file.writeFile(bytes)
        hash.update(bytes)
        received += bytes.byteLength
        progress(received)
      })
      await file.sync()
    } finally {
      await file.close()
    }
    signal.throwIfAborted()
    if (received !== info.size || hash.digest('hex') !== info.sha256)
      throw Error('更新包校验失败，已丢弃下载文件，请重新下载。')
    await rename(part, target)
    return target
  } catch (e) {
    await unlink(part).catch(() => {})
    throw e
  }
}
