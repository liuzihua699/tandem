// Opt-in verification of the same private npm prefix used by the desktop installer.
// No account login or model request. Does not modify the selected CLI in Tandem.
import { resolve } from 'node:path'
import { install } from '../src/main/agents/install.ts'
import { AgentSandboxes } from '../src/main/agents/sandbox.ts'
import { agents } from '../src/shared/types.ts'
const list = process.argv.slice(2)
const isolated = list[0] === '--sandbox'
if (isolated) list.shift()
const boxes = new AgentSandboxes(resolve('.local', 'sandbox-check'))
if (!list.length || !list.every(name => agents.includes(name)))
  throw Error('Pass one or more CLI ids: ' + agents.join(', '))
async function worker() {
  while (list.length) {
    const a = list.shift()
    try {
      const box = { id: crypto.randomUUID(), name: 'Test ' + a, agent: a, servers: [], skills: [] }
      const p = isolated
        ? await boxes.provision(box)
        : await install(resolve('.local/cli-check'), a, 'native')
      if (isolated) {
        const result = await boxes.check(box)
        if (result.probe.path !== p.path || !p.path.includes(box.id)) throw Error('Expected a standalone CLI')
      }
      console.log(a, p.ok, p.version)
    } catch (e) {
      process.exitCode = 1
      console.error(a, e.message)
    }
  }
}
if (isolated) await worker()
else await Promise.all([worker(), worker()])
