import type { Release } from '../shared/release.ts'
import type { updateActions, UpdateState } from '../shared/updates.ts'

type Host = {
  current: string
  supported: boolean
  notify: (state: UpdateState) => void
  blocked: () => string
  find: (signal: AbortSignal) => Promise<Release | null>
  cached: (release: Release) => Promise<boolean>
  download: (release: Release, signal: AbortSignal, progress: (n: number) => void) => Promise<void>
  prepare: (release: Release, allow: () => boolean) => Promise<boolean>
  restart: () => void
}

function message(error: unknown) {
  const msg = error instanceof Error ? error.message : ''
  if ((error as NodeJS.ErrnoException)?.code === 'ENOSPC') return '磁盘空间不足，请清理后重试。'
  if (/^(EACCES|EPERM|EBUSY|EROFS)/.test(msg)) return '更新目录无法写入，请关闭占用文件的程序或手动解压新版。'
  return /[\u4e00-\u9fa5]/.test(msg) && msg.length <= 150 ? msg : '无法完成更新，请检查 GitHub 连接后重试。'
}

export class DesktopUpdates {
  private host: Host
  private transfer?: AbortController
  private release?: Release
  private closed = false
  view: UpdateState
  constructor(host: Host, rollback = false) {
    this.host = host
    this.view = {
      rolledBack: rollback,
      current: host.current,
      supported: host.supported,
      phase: rollback ? 'error' : 'idle',
      message: rollback ? '新版未能启动，已恢复原版本。请检查发布说明后再更新。' : undefined,
    }
  }
  private set(patch: Partial<UpdateState>) {
    this.view = { ...this.view, rolledBack: false, message: undefined, ...patch }
    if (!this.closed) this.host.notify(this.view)
  }
  get switching() {
    return this.view.phase === 'restarting'
  }
  get preparing() {
    return this.view.phase === 'preparing'
  }
  dispose() {
    this.closed = true
    this.transfer?.abort()
  }
  async action(op: (typeof updateActions)[number]) {
    if (op === 'cancel') this.transfer?.abort()
    if (
      this.closed ||
      !this.view.supported ||
      this.transfer ||
      this.preparing ||
      this.switching ||
      op === 'state' ||
      op === 'cancel' ||
      op === 'open'
    )
      return this.view
    if (op === 'check') {
      this.transfer = new AbortController()
      this.set({ phase: 'checking', latest: undefined, size: undefined, received: undefined })
      this.release = undefined
      try {
        const release = await this.host.find(
          AbortSignal.any([this.transfer.signal, AbortSignal.timeout(20000)]),
        )
        const cached = release && (await this.host.cached(release))
        this.release = release ?? undefined
        this.set({
          phase: !release ? 'current' : cached ? 'ready' : 'available',
          latest: release?.version,
          size: release?.size,
          checkedAt: Date.now(),
        })
      } catch (error) {
        this.set({ phase: 'error', message: message(error) })
      } finally {
        this.transfer = undefined
      }
      return this.view
    }
    const release = this.release
    if (!release) return this.view
    if (this.view.phase === 'available') {
      const controller = (this.transfer = new AbortController())
      this.set({ phase: 'downloading', received: 0 })
      try {
        await this.host.download(
          release,
          AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60 * 1000)]),
          received => {
            if (received === release.size || received - (this.view.received ?? 0) >= release.size / 200)
              this.set({ received })
          },
        )
        controller.signal.throwIfAborted()
        this.set({ phase: 'ready', received: release.size })
      } catch (error) {
        this.set({
          phase: 'available',
          received: 0,
          message: controller.signal.aborted ? '已取消下载。' : message(error),
        })
        return this.view
      } finally {
        this.transfer = undefined
      }
    }
    if (this.closed || op === 'download' || this.view.phase !== 'ready') return this.view
    const blocked = this.host.blocked()
    if (blocked) {
      this.set({ phase: 'ready', message: blocked })
      return this.view
    }
    this.set({ phase: 'preparing' })
    try {
      let reason = ''
      const accepted = await this.host.prepare(release, () => {
        reason = this.host.blocked()
        if (this.closed || reason) return false
        // From this point the main process rejects new work, even while the helper receives its acknowledgement.
        this.set({ phase: 'restarting' })
        return true
      })
      if (!accepted || !this.switching)
        this.set({ phase: 'ready', message: reason || '已停止更新，请稍后重试。' })
      else this.host.restart()
    } catch (error) {
      this.set({ phase: 'available', message: message(error) })
    }
    return this.view
  }
}
