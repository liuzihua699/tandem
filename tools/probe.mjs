import { probe } from '../src/main/agents/probe.ts'
import { agents, defaults } from '../src/shared/types.ts'
for (const profile of await Promise.all(agents.map(a => probe(a, defaults.agents[a])))) {
  console.log(profile.agent, profile.host, profile.version, profile.ok ? 'OK' : profile.error)
  if (!profile.ok) process.exitCode = 1
}
