import { app } from 'electron'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'
import { createReadStream, writeFileSync } from 'node:fs'
import { copyFile, mkdir, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fetchRelease } from './update-transport.ts'
import { findRelease, downloadRelease } from './update-feed.ts'
import { DesktopUpdates } from './updates.ts'
import type { Release } from '../shared/release.ts'
import type { UpdateState } from '../shared/updates.ts'

async function cached(path: string, release: Release) {
  try {
    if ((await stat(path)).size !== release.size) return false
    const hash = createHash('sha256')
    for await (const bytes of createReadStream(path)) hash.update(bytes)
    return hash.digest('hex') === release.sha256
  } catch {
    return false
  }
}

// Keep both pipes open until the native helper has verified the ZIP, started a
// hidden probe and received an explicit response from the still-running app.
async function prepare(data: string, cache: string, release: Release, allow: () => boolean) {
  const worker = join(cache, 'TandemUpdate.exe')
  await copyFile(join(process.resourcesPath, 'TandemUpdate.exe'), worker)
  const args = [
    dirname(process.execPath),
    app.getVersion(),
    release.version,
    release.sha256,
    data,
    String(process.pid),
  ]
  return new Promise<boolean>((resolve, reject) => {
    const child = spawn(worker, args, {
      cwd: cache,
      windowsHide: true,
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const lines = createInterface({ input: child.stdout })
    const timer = setTimeout(() => finish(false, '更新准备超时。原版本未更改。'), 150000)
    let done = false
    let approved = false
    let veto = false
    function finish(success: boolean, error?: string) {
      if (done) return
      done = true
      clearTimeout(timer)
      lines.close()
      child.stdin.destroy()
      child.stdout.destroy()
      child.unref()
      if (error) reject(Error(error))
      else resolve(success)
    }
    child.once('error', () => finish(false, '无法启动更新助手，请检查文件权限。'))
    child.stdin.on('error', () => finish(false, '更新助手连接中断。'))
    child.stdout.on('error', () => finish(false, '更新助手连接中断。'))
    child.once('close', () => finish(false, veto ? undefined : '更新助手提前退出，未安装新版。'))
    lines.on('line', line => {
      if (line === 'READY' && !approved && !veto) {
        approved = allow()
        veto = !approved
        child.stdin.end(approved ? 'INSTALL\n' : 'ABORT\n')
      } else if (line === 'ACCEPTED' && approved) finish(true)
      else if (line.startsWith('FAIL ')) finish(false, line.slice(5))
    })
  })
}

export function portableUpdates(data: string, blocked: () => string, notify: (value: UpdateState) => void) {
  const cache = join(data, 'updates')
  const archive = join(cache, 'package.zip')
  const rollback = process.env.TANDEM_ROLLBACK === '1'
  delete process.env.TANDEM_ROLLBACK
  const service = new DesktopUpdates(
    {
      current: app.getVersion(),
      supported:
        app.isPackaged &&
        process.platform === 'win32' &&
        process.arch === 'x64' &&
        basename(process.execPath).toLowerCase() === 'tandem.exe',
      blocked,
      notify,
      find: signal => findRelease(app.getVersion(), fetchRelease, signal),
      cached: release => cached(archive, release),
      async download(release, signal, progress) {
        await mkdir(cache, { recursive: true })
        await unlink(archive + '.part').catch(() => {})
        await downloadRelease(release, cache, fetchRelease, signal, progress)
      },
      prepare: (info, allow) => prepare(data, cache, info, allow),
      restart: () => setImmediate(() => app.quit()),
    },
    rollback,
  )
  return service
}

// The renderer sends this only after it has booted the store and mounted the workbench.
export function acknowledgeStartup(data: string, hidden: boolean) {
  const work = process.env.TANDEM_UPDATE_SESSION
  if (work && /^\.tandem-update-\d+$/.test(work)) {
    delete process.env.TANDEM_UPDATE_SESSION
    writeFileSync(join(dirname(dirname(process.execPath)), work, 'started'), app.getVersion(), { flag: 'wx' })
  }
  if (hidden && process.env.TANDEM_UPDATE_PROBE === '1') {
    delete process.env.TANDEM_UPDATE_PROBE
    writeFileSync(join(data, 'probe-ready'), app.getVersion())
    setImmediate(() => app.quit())
  }
}
