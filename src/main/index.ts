import { portableUpdates, acknowledgeStartup } from './portable.ts'
import { releaseURL } from '../shared/release.ts'
import { GitHub, cliAPI } from './issue-github.ts'
import { IssueProjects } from './issue-project.ts'
import { IssueDesk } from './issues.ts'
import { projectURL, type IssueAction } from '../shared/issues.ts'
import { adapters } from '../shared/sources.ts'
import { localCatalog } from './agents/model-catalog.ts'
import { app, safeStorage, BrowserWindow, dialog, ipcMain, Menu, shell, session, screen } from 'electron'
import { join, isAbsolute, resolve } from 'node:path'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { writeFile, readFile, stat } from 'node:fs/promises'
import { capture, parseTemplate } from '../shared/templates.ts'
import { pathToFileURL } from 'node:url'
import { Store } from './store.ts'
import { Engine } from './engine.ts'
import { agents, requestSchema } from '../shared/types.ts'
import type { Skill, Request } from '../shared/types.ts'
import { node } from '../shared/workflow.ts'
import { compose, defaultsFor } from '../shared/prompts.ts'
import { exportFile, loadDocuments, supported, documentBundle } from './materials.ts'
import { readWebDocument } from './web-material.ts'
import { discoverMcp } from './agents/mcp-registry.ts'
import { checkService, previewMcp } from './agents/mcp-client.ts'
import { preview } from './changes.ts'
import { install, installing, configureAgent, discoverModels } from './agents/install.ts'
import { catalog } from '../shared/catalog.ts'

app.setName('Tandem')
app.setAppUserModelId('dev.tandem.studio')
const testPath = process.env.TANDEM_DATA_DIR
const hidden = process.env.TANDEM_TEST_HIDDEN === '1'
if (hidden) {
  process.on('uncaughtException', e => {
    console.error(e)
    app.exit(1)
  })
  if (
    !testPath ||
    !isAbsolute(testPath) ||
    resolve(testPath).toLowerCase() === resolve(app.getPath('appData'), 'TandemStudio').toLowerCase()
  )
    app.exit(2)
  // A failed headless test must never fall back to a desktop dialog or activate the real window.
  const blocked = () => {
    throw Error('隐藏测试禁止打开系统窗口，请显式提供模拟文件选择器')
  }
  Object.assign(dialog, {
    showMessageBox: blocked,
    showMessageBoxSync: blocked,
    showSaveDialog: blocked,
    showOpenDialog: blocked,
    showErrorBox: blocked,
  })
  Object.assign(shell, { openExternal: blocked, openPath: blocked })
}
const data = testPath && isAbsolute(testPath) ? testPath : join(app.getPath('appData'), 'TandemStudio')
mkdirSync(data, { recursive: true })
app.setPath('userData', data)
const source = app.getAppPath()
const page = join(source, 'dist/web/index.html')
const skill = (name: Skill) => readFileSync(join(source, 'resources', 'matt', name, 'SKILL.md'), 'utf8')
let win: BrowserWindow
let db: Store
let engine: Engine
let quitting = false
let desk: IssueDesk
let updates: ReturnType<typeof portableUpdates>
let activeCalls = 0
let mounted = false
function updateBlocker() {
  if (quitting || win.isDestroyed()) return '工作台正在关闭。'
  if (engine.busy || engine.scheduling) return '有需求或对话正在运行，结束后再重启更新。'
  if (desk.busy) return 'Issue 工作台正在处理任务，结束后再重启更新。'
  if (installing()) return 'Agent 安装完成后再重启更新。'
  if (activeCalls) return '工作台仍在处理操作，请稍后重启更新。'
  return ''
}
function scheduleUpdates() {
  const check = () => {
    if (
      !quitting &&
      db.settings.automaticUpdates !== false &&
      ['idle', 'current', 'error', 'available'].includes(updates.view.phase)
    )
      void updates.action('check')
  }
  if (updates.view.phase === 'idle') setTimeout(check, 12000).unref()
  setInterval(check, 6 * 60 * 60 * 1000).unref()
}
function issueAction(a: IssueAction) {
  switch (a.op) {
    case 'view':
      return desk.view()
    case 'sync':
      return desk.sync()
    case 'begin':
      return desk.begin(a.botId)
    case 'discard':
      return desk.discard(a.id)
    case 'say':
      return desk.say(a.id, a.text)
    case 'propose':
      return desk.propose(a.id)
    case 'save':
      return desk.saveProposal(a.id, a.proposal)
    case 'publish':
      return desk.publish(a.id, a.proposal, a.viewerId)
    case 'allowRetry':
      return desk.allowRetry(a.id)
    case 'claim':
      return desk.claim(a.number, a.botId, a.viewerId)
    case 'stop':
      return desk.stop(a.key)
    case 'preview':
      return desk.preview(a.number)
    case 'submit':
      return desk.submit(a.number, a.proposal, a.digest, a.viewerId)
    case 'retryPull':
      return desk.retryPull(a.number, a.viewerId)
    case 'update':
      return desk.update(a.number, a.title, a.digest, a.viewerId)
    case 'open':
      return shell.openExternal(projectURL + (a.target === 'issue' ? '/issues/' : '/pull/') + a.number)
    case 'site':
      return shell.openExternal(a.target === 'repo' ? projectURL + '/issues' : 'https://cli.github.com/')
  }
}
async function handle(req: Request): Promise<unknown> {
  if (
    hidden &&
    (req.cmd === 'configureAgent' ||
      (req.cmd === 'sandbox' && req.op === 'configure') ||
      (req.cmd === 'window' && req.op !== 'maximized'))
  )
    throw Error('隐藏测试不打开窗口')
  switch (req.cmd) {
    case 'updates':
      if (req.op === 'open') return shell.openExternal(releaseURL + '/latest')
      if (req.op === 'state' && !mounted) {
        mounted = true
        acknowledgeStartup(data, hidden)
      }
      return updates.action(req.op)
    case 'issues':
      return issueAction(req.action)
    case 'discoverMcp':
      return discoverMcp()
    case 'checkMcp':
      return checkService(req.server)
    case 'readMcp':
      return previewMcp(req.url, req.server, req.rule)
    case 'readUrl':
      return readWebDocument(req.url)
    case 'installSandbox':
      return engine.sandboxes.provision(req.value)
    case 'sandbox': {
      const box = db.settings.sandboxes.find(b => b.id === req.id)
      if (!box) throw Error('沙箱不存在，请先保存设置')
      const { dir, env, config } = engine.sandboxes.open(box)
      if (req.op === 'folder') {
        const error = await shell.openPath(dir)
        if (error) throw Error(error)
        return
      }
      if (req.op === 'configure') return configureAgent(box.agent, config, env.HOME!, false, env)
      if (req.op === 'models') return discoverModels(box.agent, config, env)
      return (await engine.sandboxes.check(box)).probe
    }
    case 'exportDocuments': {
      const w = db.active(req.flow)
      const bytes = documentBundle(w)
      const target = await dialog.showSaveDialog(win, {
        title: '导出签署文档',
        defaultPath: w.name.replace(/[\\/:*?"<>|]/g, '_') + ' · 需求文档.zip',
        filters: [{ name: 'ZIP', extensions: ['zip'] }],
      })
      if (target.canceled || !target.filePath) return null
      if (!/\.zip$/i.test(target.filePath)) throw Error('请使用 .zip 扩展名')
      await writeFile(target.filePath, bytes)
      return target.filePath
    }
    case 'usage':
      return db.usage(req.flow)
    case 'boot':
      return engine.snapshot(req.flow, !req.background)
    case 'newChat':
      return engine.chat(req.data).id
    case 'renameChat':
      return engine.renameChat(req.flow, req.name)
    case 'archive':
      return engine.archive(req.flow)
    case 'readArchive':
      return engine.readArchive(req.flow)
    case 'restore':
      return engine.restore(req.flow)
    case 'new':
      return engine.create(req.data, req.materials, req.template).id
    case 'template':
      return db.template(req.id)
    case 'deleteTemplate':
      return db.deleteTemplate(req.id)
    case 'defaultTemplate':
      db.defaultTemplate = req.id
      return
    case 'saveBlueprint':
      return db.saveTemplate(req.graph, req.id)
    case 'saveTemplate':
      return db.saveTemplate(capture(db.active(req.flow), req.name, req.description), req.id)
    case 'exportTemplate': {
      const graph = db.template(req.id)
      const pick = await dialog.showSaveDialog(win, {
        title: '导出工作流模板',
        defaultPath: graph.name.replace(/[\\/:*?"<>|]/g, '_') + '.tandem.json',
        filters: [{ name: 'Tandem 模板', extensions: ['json'] }],
      })
      if (pick.canceled || !pick.filePath) return null
      if (!/\.json$/i.test(pick.filePath)) throw Error('请使用 .json 扩展名')
      await writeFile(pick.filePath, JSON.stringify(graph, null, 2), 'utf8')
      return pick.filePath
    }
    case 'importTemplate': {
      const pick = await dialog.showOpenDialog(win, {
        title: '导入工作流模板',
        properties: ['openFile'],
        filters: [{ name: 'Tandem 模板', extensions: ['json'] }],
      })
      if (pick.canceled || !pick.filePaths.length) return null
      const path = pick.filePaths[0]
      if (!/\.json$/i.test(path) || (await stat(path)).size > 16 * 1024 * 1024)
        throw Error('请选择 16 MB 以内的 JSON 模板')
      const raw = await readFile(path, 'utf8')
      let input: unknown
      try {
        input = JSON.parse(raw.replace(/^\uFEFF/, ''))
      } catch {
        throw Error('无法读取 JSON 模板')
      }
      return db.saveTemplate(parseTemplate(input))
    }
    case 'delete':
      engine.delete(req.flow)
      return
    case 'change':
      return engine.change(req.flow, req.data)
    case 'run':
      return engine.run(req.flow, req.id, req.text, req.consultRevision)
    case 'mergePreview':
      return engine.mergePreview(req.flow, req.id)
    case 'merge':
      return engine.merge(req.flow, req.id, req.digest)
    case 'openSpace': {
      const folder = engine.spacePath(req.flow, req.id)
      if (!(await stat(folder)).isDirectory()) throw Error('副本尚未就绪')
      const error = await shell.openPath(folder)
      if (error) throw Error(error)
      return
    }
    case 'consult':
      return engine.consult(req.flow, req.id, req.to, req.question, req.attach)
    case 'deliver':
      return engine.deliver(req)
    case 'runInfo':
      return db.detail(req.id)
    case 'inspectFile': {
      const run = db.detail(req.id)
      const entry = run.events.find(e => e.kind === 'git')?.files?.[req.index]
      if (!entry) throw Error('该次运行没有此文件记录')
      return preview(run.workspace || db.get(run.flow).root, entry)
    }
    case 'stop':
      return engine.stop(req.flow, req.id, req.runId)
    case 'prompt': {
      const flow = db.active(req.flow),
        s = node(flow, req.id)
      return compose(flow, s, req.text.trim() || defaultsFor[s.kind], skill, db.settings)
    }
    case 'skill':
      return skill(req.skill)
    case 'probe':
      return engine.inspect(req.agent, req.value)
    case 'installAgent':
      return install(join(data, 'agent-tools'), req.agent, req.host, req.distro)
    case 'sourceGuide':
      return shell.openExternal(adapters[req.agent].help)
    case 'agentGuide':
      return shell.openExternal(catalog[req.agent].guide)
    case 'nodeGuide':
      return shell.openExternal('https://nodejs.org/en/download')
    case 'configureAgent': {
      if (req.flow) {
        const w = db.active(req.flow)
        if (req.agent !== 'gemini' || w.demo || !w.root || (w.chat && !w.chat.bound))
          throw Error('请选择 Gemini CLI 和真实工程')
        return configureAgent(req.agent, req.value, w.root, true)
      }
      return configureAgent(req.agent, req.value, join(data, 'agent-setup', req.agent))
    }
    case 'modelCatalog': {
      if (req.sandbox) {
        const box = db.settings.sandboxes.find(b => b.id === req.sandbox && b.agent === req.agent)
        if (!box) throw Error('找不到匹配的沙箱。')
        return localCatalog(req.agent, engine.sandboxes.open(box, req.agent, 'catalog').env)
      }
      const cfg = db.settings.agents[req.agent]
      if (cfg.host === 'wsl') throw Error('当前仅支持读取本机配置。请手动输入 WSL 中的提供方 ID。')
      return localCatalog(req.agent, process.env)
    }
    case 'models':
      return discoverModels(req.agent, req.value ?? db.settings.agents[req.agent])
    case 'saveSettings':
      void Promise.all(
        (req.credential ? await engine.enroll(req.value, req.credential) : engine.settings(req.value)).map(
          a => engine.inspect(a),
        ),
      )
      return
    case 'pick': {
      const isDir = req.kind === 'folder',
        docs = req.kind === 'documents'
      const result = await dialog.showOpenDialog(win, {
        title: isDir ? '选择可信的工程目录' : docs ? '导入需求资料' : '选择本机 CLI',
        properties: isDir
          ? ['openDirectory', 'createDirectory']
          : docs
            ? ['openFile', 'multiSelections']
            : ['openFile'],
        filters: isDir
          ? []
          : docs
            ? [{ name: '需求文档', extensions: supported }]
            : [{ name: 'CLI', extensions: ['exe', 'cmd', 'bat'] }],
      })
      if (result.canceled || !result.filePaths.length) return null
      if (docs) return loadDocuments(result.filePaths)
      return result.filePaths[0]
    }
    case 'export': {
      const w = db.active(req.flow)
      const s = req.id ? node(w, req.id) : undefined
      const suffix = req.history ? ' · 记录' : s ? ' · ' + s.title : ' · 交付'
      const filename = (w.name + suffix).replace(/[\\/:*?"<>|]/g, '_') + '.md'
      const result = await dialog.showSaveDialog(win, {
        title: '导出 Markdown',
        defaultPath: filename,
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      })
      if (result.canceled || !result.filePath) return null
      if (!/\.md$/i.test(result.filePath)) throw Error('请使用 .md 扩展名')
      await writeFile(result.filePath, exportFile(w, db, s, req.history), 'utf8')
      return result.filePath
    }
    case 'open': {
      const dest =
        req.what === 'data' ? data : req.what === 'project' && req.flow ? db.active(req.flow).root : ''
      if (!dest) throw Error('当前没有可打开的项目目录')
      const { statSync } = await import('node:fs')
      if (!statSync(dest).isDirectory()) throw Error('目录不可用')
      const error = await shell.openPath(dest)
      if (error) throw Error(error)
      return
    }
    case 'window': {
      if (req.op === 'minimize') win.minimize()
      if (req.op === 'maximize') {
        if (win.isMaximized()) win.unmaximize()
        else win.maximize()
      }
      if (req.op === 'close') win.close()
      return win.isMaximized()
    }
  }
}

function create() {
  const display = screen.getPrimaryDisplay().workAreaSize
  const initial = {
    width: Math.min(1560, display.width),
    height: Math.min(985, display.height),
    maximized: display.width < 1500,
  }
  try {
    const b = JSON.parse(readFileSync(join(data, 'window.json'), 'utf8'))
    if (typeof b.width === 'number' && typeof b.height === 'number') {
      initial.width = Math.min(display.width, b.width)
      initial.height = Math.min(display.height, b.height)
      initial.maximized = !!b.maximized
    }
  } catch {}
  win = new BrowserWindow({
    width: initial.width,
    height: initial.height,
    minWidth: Math.min(1040, display.width),
    minHeight: Math.min(655, display.height),
    show: false,
    skipTaskbar: hidden,
    focusable: !hidden,
    title: 'Tandem · 同频',
    backgroundColor: '#f7f8fa',
    frame: false,
    icon: join(source, 'resources', 'icon.png'),
    webPreferences: {
      preload: join(source, 'dist/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.webContents.on('will-attach-webview', e => e.preventDefault())
  win.on('close', e => {
    if (hidden) return
    if (updates?.preparing) {
      e.preventDefault()
      return
    }
    if (installing()) {
      e.preventDefault()
      dialog.showMessageBoxSync(win, { type: 'info', message: 'Agent 正在安装，请在结束后关闭。' })
      return
    }
    if (!quitting && (engine.busy || desk.busy)) {
      e.preventDefault()
      const choice = dialog.showMessageBoxSync(win, {
        type: 'warning',
        title: '还有任务正在运行',
        message: desk.busy ? 'Issue 工作台正在处理任务，确定退出？' : '停止所有运行中的节点并退出？',
        detail: desk.busy
          ? '已发出的 GitHub 请求可能完成。下次进入工作台时请先同步核对。'
          : '已保存对话和动向。如果节点正在写代码，重新运行前请检查工作区。',
        buttons: ['继续运行', '停止并退出'],
        cancelId: 0,
        defaultId: 0,
      })
      if (choice === 0) return
      quitting = true
      desk.dispose()
      engine.shutdown()
      const start = Date.now()
      const timer = setInterval(() => {
        if (engine.busy && Date.now() - start < 9000) return
        clearInterval(timer)
        win.close()
      }, 100)
      return
    }
    const { width, height } = win.getNormalBounds()
    try {
      writeFileSync(
        join(data, 'window.json'),
        JSON.stringify({ width, height, maximized: win.isMaximized() }),
      )
    } catch {}
  })
  win.once('ready-to-show', () => {
    if (hidden) return
    if (initial.maximized) win.maximize()
    win.show()
  })
  void win.loadFile(page)
}

if (!hidden && !app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (!hidden && win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    }
  })
  app
    .whenReady()
    .then(() => {
      Menu.setApplicationMenu(null)
      session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
        callback(false),
      )
      session.defaultSession.setPermissionCheckHandler(() => false)
      db = new Store(join(data, 'studio.sqlite'), {
        fixtures: hidden && process.env.TANDEM_TEST_FIXTURES === '1',
      })
      engine = new Engine(
        db,
        skill,
        n => {
          if (win && !win.isDestroyed() && !win.webContents.isDestroyed())
            win.webContents.send('tandem:notice', n)
        },
        join(data, 'task-spaces'),
        {
          async seal(plain) {
            if (
              !(await safeStorage.isAsyncEncryptionAvailable()) ||
              (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
            )
              throw Error('无系统密钥保护')
            return safeStorage.encryptStringAsync(plain)
          },
          async open(data) {
            return (await safeStorage.decryptStringAsync(data)).result
          },
        },
      )
      // Hidden suites never access the user's remote, even if their fixture is missing.
      const fixtureNode =
        hidden && process.env.TANDEM_TEST_FIXTURES === '1' && process.env.TANDEM_TEST_GH_NODE
      const hub = hidden
        ? new GitHub(
            fixtureNode && isAbsolute(fixtureNode)
              ? cliAPI(fixtureNode, [join(data, 'github.cjs')])
              : async () => {
                  throw Error('隐藏测试未启用 GitHub 模拟服务。')
                },
          )
        : new GitHub()
      desk = new IssueDesk(
        engine,
        hub,
        () => {
          if (win && !win.isDestroyed() && !win.webContents.isDestroyed())
            win.webContents.send('tandem:notice', { kind: 'refresh' })
        },
        new IssueProjects(join(data, 'issue-projects'), hidden ? join(data, 'test-upstream.git') : undefined),
      )
      updates = portableUpdates(data, updateBlocker, state => {
        if (win && !win.isDestroyed() && !win.webContents.isDestroyed())
          win.webContents.send('tandem:notice', { kind: 'updates', state })
      })
      ipcMain.handle('tandem:call', async (event, value) => {
        try {
          if (
            event.sender !== win.webContents ||
            event.senderFrame !== win.webContents.mainFrame ||
            event.senderFrame.url.split('#')[0] !== pathToFileURL(resolve(page)).href
          )
            throw Error('仅允许本地工作台调用')
          const parsed = requestSchema.safeParse(value)
          if (!parsed.success)
            throw Error(
              '请检查输入 · ' + parsed.error.issues[0].path.join('.') + ' ' + parsed.error.issues[0].message,
            )
          if (updates.switching) throw Error('即将重启更新，请稍后再操作。')
          const tracked = parsed.data.cmd !== 'updates'
          if (tracked) activeCalls++
          try {
            return { ok: true, value: await handle(parsed.data) }
          } finally {
            if (tracked) activeCalls--
          }
        } catch (e) {
          return { ok: false, error: (e as Error).message }
        }
      })
      create()
      if (!hidden && updates.view.supported) scheduleUpdates()
      if (!hidden) void Promise.all(agents.map(a => engine.inspect(a)))
    })
    .catch(e => {
      if (hidden || process.env.TANDEM_UPDATE_SESSION) console.error(e)
      else dialog.showErrorBox('Tandem 无法启动', String(e))
      app.quit()
    })
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => {
    updates?.dispose()
    desk?.dispose()
    engine?.dispose()
    db?.close()
  })
}
