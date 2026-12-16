// Test an actual ZIP, detached worker, directory swap and renderer heartbeat.
// Only the disposable *old* copy is patched. The candidate is byte-for-byte the packaged build.
import { createPackage, extractAll } from '@electron/asar'
import { _electron as electron } from 'playwright'
import { strict as assert } from 'node:assert'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { releaseKey, releaseURL, zipName } from '../src/shared/release.ts'
import { signRelease } from './sign-release.ts'
import { captureHidden } from './desktop.mjs'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const old = version === '1.10.0' ? '1.9.9' : '0.0.1'
const source = resolve('release', 'Tandem-' + version + '-win32-x64')
const archive = resolve('release', zipName(version))
const scratch = resolve('.local')
mkdirSync(scratch, { recursive: true })
const base = mkdtempSync(join(scratch, 'update-e2e-'))
const root = join(base, 'Tandem 便携版')
const data = join(base, 'profile')
const file = join(root, 'resources', 'app.asar')
const extract = join(base, 'unpacked')
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const release = { version, size: statSync(archive).size, sha256: digest(archive) }
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const sig = signRelease(
  release,
  privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  key,
).toString('base64')
const env = { ...process.env, TANDEM_TEST_HIDDEN: '1', TANDEM_DATA_DIR: data }
for (const k of Object.keys(env))
  if (
    /^(ELECTRON_RUN_AS_NODE|TANDEM_UPDATE_|TANDEM_TEST_FIXTURES|TANDEM_RELEASE_|GH_|GITHUB_|OPENAI_)/i.test(k)
  )
    delete env[k]
const executablePath = join(root, 'Tandem.exe')
console.log('Testing in', base)
mkdirSync(data)
function copyDir(from, to) {
  mkdirSync(to, { recursive: true })
  for (const name of readdirSync(from)) {
    const path = join(from, name)
    if (statSync(path).isDirectory()) copyDir(path, join(to, name))
    else copyFileSync(path, join(to, name))
  }
}
copyDir(source, root)
console.log('Created portable fixture')
extractAll(file, extract)
function edit(path, replace) {
  writeFileSync(path, replace(readFileSync(path, 'utf8')))
}
edit(join(extract, 'package.json'), s => JSON.stringify({ ...JSON.parse(s), version: old }))
edit(join(extract, 'dist', 'main.cjs'), s => {
  assert.ok(s.includes(releaseKey))
  return s.replace(releaseKey, key)
})
await createPackage(extract, file)
console.log('Prepared test key')
edit(join(root, 'tandem-install.json'), s => {
  const inventory = JSON.parse(s)
  inventory.version = old
  inventory.files['resources/app.asar'] = digest(file)
  return JSON.stringify(inventory)
})
let app,
  p,
  completed = false
const errors = []
async function open() {
  app = await electron.launch({ executablePath, args: [], env, timeout: 60000 })
  p = await app.firstWindow()
  p.setDefaultTimeout(20000)
  p.on('pageerror', e => errors.push(e.message))
  await p.locator('.workbench').waitFor()
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), data)
  await app.evaluate(({ BrowserWindow }) => {
    const [w] = BrowserWindow.getAllWindows()
    if (w.isVisible() || w.isFocused() || process.env.TANDEM_TEST_HIDDEN !== '1')
      throw Error('Expected hidden mode')
    w.setSize(1370, 900)
  })
}
const call = req => p.evaluate(req => window.tandem.invoke(req), req)
const click = label => p.getByRole('button', { name: label, exact: true }).last().click()
const shot = async name => {
  if (process.env.CI !== 'true') await captureHidden(app, join(base, name + '.png'))
}
async function waitFor(check, message) {
  for (let i = 0; i < 480; i++) {
    if (await check()) return
    await delay(250)
  }
  throw Error(message)
}
try {
  await open()
  console.log('Opened previous build')
  const chat = await call({ cmd: 'newChat', data: { agent: 'codex', root: '' } })
  await call({ cmd: 'renameChat', flow: chat, name: '更新前的对话' })
  assert.equal(await app.evaluate(({ app }) => app.getVersion()), old)
  const url = releaseURL + '/download/v' + version + '/' + zipName(version)
  // Replace the network in this process only. There is no test server or test key in production.
  await app.evaluate(
    ({ net }, { url, info, sig, zip }) => {
      const { EventEmitter } = process.getBuiltinModule('events')
      const { Readable } = process.getBuiltinModule('stream')
      const fs = process.getBuiltinModule('fs')
      Object.defineProperty(net, 'request', {
        configurable: true,
        value: options => {
          if (options.credentials !== 'omit' || options.redirect !== 'manual')
            throw Error('Unexpected transport')
          const req = new EventEmitter()
          req.setHeader = () => {}
          req.abort = () => req.emit('close')
          req.end = () =>
            queueMicrotask(() => {
              const name = url.split('/').pop()
              const dest = 'https://release-assets.githubusercontent.com/tandem-test'
              let response
              if (options.url === 'https://api.github.com/repos/liuzihua699/tandem/releases/latest') {
                response = Readable.from([
                  Buffer.from(
                    JSON.stringify({
                      tag_name: 'v' + info.version,
                      draft: false,
                      prerelease: false,
                      assets: [
                        { name, size: info.size, digest: 'sha256:' + info.sha256 },
                        { name: name + '.sig', size: 64 },
                      ],
                    }),
                  ),
                ])
              } else if (options.url === url + '.sig') response = Readable.from([Buffer.from(sig, 'base64')])
              else if (options.url === url) return req.emit('redirect', 302, 'GET', dest, {})
              else if (options.url === dest) response = fs.createReadStream(zip)
              else throw Error('Unexpected network access')
              response.headers = {}
              response.statusCode = 200
              req.emit('response', response)
            })
          return req
        },
      })
    },
    { url, info: release, sig, zip: archive },
  )
  await p.locator('button[title="工作台设置"]').click()
  await p.getByText(old, { exact: true }).waitFor()
  await click('检查更新')
  await p.locator('.desktop-update.has-release').waitFor()
  await shot('available')
  await click('仅下载')
  await p.getByText(/已下载，签名和文件校验通过/).waitFor({ timeout: 90000 })
  await shot('ready')
  assert.equal(digest(join(data, 'updates', 'package.zip')), release.sha256)
  const note = join(root, '用户文件.txt')
  writeFileSync(note, '不可丢失')
  console.log('Verified download')
  const result = await call({ cmd: 'updates', op: 'apply' })
  assert.match(result.message ?? '', /额外文件/)
  assert.equal(readFileSync(note, 'utf8'), '不可丢失')
  unlinkSync(note)
  await click('重新检查')
  await p.getByText(/已下载，签名和文件校验通过/).waitFor()
  await app.evaluate(() => {
    process.env.TANDEM_UPDATE_PROBE = '1'
  })
  await click('重启并更新')
  const closed = app.waitForEvent('close', { timeout: 130000 })
  await click('重启并更新')
  // The window can disappear between isClosed() and the next DOM call.
  // Wait on the app event, with the visible preflight error as the only early failure.
  const problem = p.locator('.update-problem')
  await Promise.race([
    closed,
    problem.waitFor({ state: 'visible', timeout: 120000 }).then(
      async () => {
        throw Error(await problem.innerText())
      },
      () => closed,
    ),
  ])
  app = undefined
  await waitFor(() => existsSync(join(data, 'probe-ready')), 'New version did not acknowledge startup')
  assert.equal(readFileSync(join(data, 'probe-ready'), 'utf8'), version)
  await waitFor(
    () => !readdirSync(base).some(n => n.startsWith('.tandem-update-')),
    'Old installation was not cleaned',
  )
  assert.equal(digest(file), digest(join(source, 'resources/app.asar')))
  assert.equal(digest(executablePath), digest(join(source, 'Tandem.exe')))
  await open()
  assert.equal(await app.evaluate(({ app }) => app.getVersion()), version)
  assert.ok(
    (await call({ cmd: 'boot' })).chats.some(item => item.id === chat && item.name === '更新前的对话'),
  )
  await p.locator('button[title="工作台设置"]').click()
  await p.getByText(version, { exact: true }).waitFor()
  await shot('updated')
  assert.deepEqual(errors, [])
  completed = true
  console.log(
    'PASS · verified signed ZIP, user-file protection, probe, restart, path, profile and cleanup',
    version,
  )
} finally {
  if (app) await app.close().catch(() => {})
  if (completed && dirname(base) === scratch && basename(base).startsWith('update-e2e-')) {
    for (const owned of [root, extract, data])
      rmSync(owned, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  }
}
