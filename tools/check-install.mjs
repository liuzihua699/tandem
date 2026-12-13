// Opt-in verification of the same private npm prefix used by the desktop installer.
// No account login or model request. Does not modify the selected CLI in Tandem.
import { resolve } from 'node:path'
import { install } from '../src/main/agents/install.ts'
import { agents } from '../src/shared/types.ts'
const list = process.argv.slice(2)
if (!list.length || !list.every(name => agents.includes(name)))
  throw Error('Pass one or more CLI ids: ' + agents.join(', '))
async function worker() {
  while (list.length) {
    const a = list.shift()
    try {
      const p = await install(resolve('.local/cli-check'), a, 'native')
      console.log(a, p.ok, p.version)
    } catch (e) {
      process.exitCode = 1
      console.error(a, e.message)
    }
  }
}
await Promise.all([worker(), worker()])
