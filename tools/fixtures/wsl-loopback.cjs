// Only started by check-wsl.mjs in a fresh Linux temp home with an empty environment.
const { createServer } = require('node:http')
const { spawn } = require('node:child_process')
const { join } = require('node:path')
const { mkdirSync, writeFileSync } = require('node:fs')
const { strict: assert } = require('node:assert')
const [agent, cli, ...args] = process.argv.slice(2)
const home = process.env.HOME
assert.match(home, /^\/tmp\/tmp\.[A-Za-z0-9]+$/)
if (agent === 'dsh') assert.ok(process.env.DSH_PERMISSION_MODE === 'read-only' || args.includes('read-only'))
const ids = ['loopback-primary', 'loopback-secondary']
let verified = false
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  if (req.method !== 'POST') {
    res.end('{}')
    return
  }
  const data = JSON.parse(body)
  if (body.includes('TANDEM_LOCAL_WSL_CHECK') && data.model === ids[1]) verified = true
  const reply = { id: 'chatcmpl-1', model: data.model, created: Math.floor(Date.now() / 1000) }
  if (!data.stream) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        ...reply,
        object: 'chat.completion',
        choices: [
          { index: 0, message: { role: 'assistant', content: 'WSL_LOCAL_OK' }, finish_reason: 'stop' },
        ],
      }),
    )
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' })
  for (const end of [false, true])
    res.write(
      'data: ' +
        JSON.stringify({
          ...reply,
          object: 'chat.completion.chunk',
          choices: [
            {
              index: 0,
              delta: end ? {} : { role: 'assistant', content: 'WSL_LOCAL_OK' },
              finish_reason: end ? 'stop' : null,
            },
          ],
        }) +
        '\n\n',
    )
  res.end('data: [DONE]\n\n')
})
server.listen(0, '127.0.0.1', () => {
  const baseURL = 'http://127.0.0.1:' + server.address().port + '/v1'
  const dsh = join(home, 'dsh')
  const oc = join(home, 'opencode.json')
  const env = {
    ...process.env,
    DSH_HOME: dsh,
    DO_NOT_TRACK: '1',
    LOCAL_KEY: 'local-fixture',
    OPENCODE_CONFIG: oc,
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: 'localhost,127.0.0.1',
  }
  mkdirSync(dsh)
  writeFileSync(
    join(dsh, 'cordis.patch.yml'),
    JSON.stringify([
      {
        id: 'llm-pi-ai',
        config: {
          providers: {
            fixture: {
              apiKeyEnv: 'LOCAL_KEY',
              api: 'openai-completions',
              baseURL,
              models: ids.map(id => ({ id })),
            },
          },
        },
      },
      { id: 'agent-default-model', config: { provider: 'fixture', model: ids[0] } },
    ]),
  )
  const models = Object.fromEntries(ids.map(id => [id, { name: id }]))
  const options = { name: 'local', env: ['LOCAL_KEY'], models }
  writeFileSync(
    oc,
    JSON.stringify(
      args.includes('--standalone')
        ? {
            providers: {
              fixture: {
                ...options,
                package: '@opencode/ai/providers/openai-compatible',
                settings: { baseURL },
              },
            },
          }
        : { provider: { fixture: { ...options, npm: '@ai-sdk/openai-compatible', options: { baseURL } } } },
    ),
  )
  const tool = spawn(cli, args, { stdio: 'inherit', env })
  tool.on('close', code => {
    server.close()
    server.closeAllConnections()
    process.exitCode = code || (!verified ? 2 : 0)
  })
})
