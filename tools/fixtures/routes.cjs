const { readFileSync } = require('node:fs')
const { createHash } = require('node:crypto')
const agent = process.argv[2]
const env = process.env
if (process.argv.includes('--version') || process.argv.includes('--help')) {
  require('./chat.cjs')
} else if (agent === 'claude' && env.ANTHROPIC_BASE_URL === 'https://gateway.example.test') {
  const key = env.ANTHROPIC_API_KEY
  if (!key || process.argv.includes(key) || readFileSync(0, 'utf8').includes(key)) process.exit(4)
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 12)
  console.error('Simulated CLI diagnostic ' + key)
  console.log(
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: '模拟服务 ' + hash + ' ' + key,
    }),
  )
} else {
  if (agent === 'pi' && process.argv.includes('--provider')) {
    if (
      !env.PI_CODING_AGENT_DIR?.includes('agent-sandboxes') ||
      !process.argv.includes('team') ||
      !process.argv.some(t => /^review-(fast|pro)$/.test(t))
    )
      process.exit(3)
  }
  require('./chat.cjs')
}
