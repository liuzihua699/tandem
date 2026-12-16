import test from 'node:test'
import assert from 'node:assert/strict'
import { DesktopUpdates } from '../src/main/updates.ts'
import { requestSchema } from '../src/shared/types.ts'

const release = { version: '1.10.0', size: 1024, sha256: 'a'.repeat(64) }
function fixture() {
  const state = { busy: '', downloads: 0, prepared: 0, restarts: 0, online: true }
  const phases: string[] = []
  const setup = {
    current: '1.9.0',
    supported: true,
    blocked: () => state.busy,
    find: async () => (state.online ? release : null),
    cached: async () => false,
    download: async () => {
      state.downloads++
    },
    prepare: async (_info: typeof release, allow: () => boolean) => {
      state.prepared++
      return allow()
    },
    restart: () => {
      state.restarts++
    },
    notify: (s: { phase: string }) => phases.push(s.phase),
  }
  return { setup, state, phases }
}
test('background detection never downloads or restarts without a click, one action updates when idle', async () => {
  const { setup, state, phases } = fixture()
  const app = new DesktopUpdates(setup)
  await app.action('check')
  assert.equal(app.view.latest, release.version)
  assert.equal(state.downloads, 0)
  assert.equal(state.restarts, 0)
  await app.action('apply')
  assert.equal(state.downloads, 1)
  assert.equal(state.restarts, 1)
  assert.deepEqual(phases, ['checking', 'available', 'downloading', 'ready', 'preparing', 'restarting'])
})
test('a new running task between download and restart vetoes the switch. retry reuses the verified zip', async () => {
  const { setup, state } = fixture()
  const app = new DesktopUpdates({
    ...setup,
    prepare: async (_, allow) => {
      if (!state.prepared++) state.busy = '需求正在运行'
      return allow()
    },
  })
  await app.action('check')
  await app.action('apply')
  assert.equal(app.view.phase, 'ready')
  assert.match(app.view.message ?? '', /正在运行/)
  assert.equal(state.restarts, 0)
  await app.action('apply')
  assert.equal(state.prepared, 1)
  state.busy = ''
  await app.action('apply')
  assert.equal(state.downloads, 1)
  assert.equal(state.restarts, 1)
})
test('cancel or a failed transfer leaves the current app intact and retryable', async () => {
  const { setup, state } = fixture()
  const app = new DesktopUpdates({
    ...setup,
    download: async (_, signal) => {
      if (state.downloads++) throw Error('校验失败')
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('abort'))))
    },
  })
  await app.action('check')
  const pending = app.action('apply')
  await app.action('apply')
  await app.action('cancel')
  await pending
  assert.equal(state.downloads, 1)
  assert.equal(app.view.phase, 'available')
  await app.action('apply')
  assert.match(app.view.message ?? '', /校验失败/)
  assert.equal(state.prepared, 0)
  assert.equal(state.restarts, 0)
})
test('manual download, failed preflight, no update and unsupported platform are safe', async () => {
  const { setup, state } = fixture()
  const app = new DesktopUpdates({
    ...setup,
    prepare: async () => {
      throw Error('预检失败')
    },
  })
  await app.action('check')
  await app.action('download')
  assert.equal(state.restarts, 0)
  await app.action('apply')
  assert.match(app.view.message ?? '', /预检失败/)
  assert.equal(state.restarts, 0)
  state.online = false
  await app.action('check')
  assert.equal(app.view.phase, 'current')
  const dev = new DesktopUpdates({ ...setup, supported: false })
  await dev.action('apply')
  assert.equal(state.downloads, 1)
  assert.equal(
    requestSchema.safeParse({ cmd: 'updates', op: 'apply', url: 'https://example.com' }).success,
    false,
  )
  assert.equal(requestSchema.safeParse({ cmd: 'updates', op: 'apply' }).success, true)
})
