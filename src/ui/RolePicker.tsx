import { Users } from 'lucide-react'
import { agents, names, roles, roleNames } from '../shared/types'
import type { Agent, Role, Roles } from '../shared/types'
import { Select, useStudio } from './ui'
import { BotSelect, ModelField } from './Agents'
import { assignment } from '../shared/bots'

export function RolePicker({ value, update }: { value: Roles; update: (v: Roles) => void }) {
  const { settings } = useStudio()
  const entries = roles.filter(k => value[k])
  function change(k: Role, agent?: Agent, model?: string) {
    const next = { ...value }
    if (agent) {
      const bot = next[k]?.bot
      const sandbox = next[k]?.agent === agent ? next[k]?.sandbox : undefined
      next[k] = {
        agent,
        model,
        sandbox,
        bot: bot ? { ...bot, agent, model, sandbox, profileId: undefined, profile: undefined } : undefined,
      }
    } else delete next[k]
    update(next)
  }
  return (
    <details className="role-picker">
      <summary>
        <Users size={15} />
        <b className="grow">动态任务分工</b>
        <small>{entries.length ? entries.length + ' 个角色已指定' : '默认跟随任务'}</small>
      </summary>
      <div className="roles-body">
        <p className="hint">为下一批节点指定 Bot。分工优先于单项任务，已生成的节点保持原配置。</p>
        {roles.map(k => {
          const agent = value[k]?.agent
          return (
            <div className="role-line" key={k}>
              <span>{roleNames[k]}</span>
              <BotSelect
                brief
                label={roleNames[k] + ' Bot'}
                bot={value[k]?.bot}
                empty="按任务与职责"
                change={bot => {
                  const next = { ...value }
                  if (!bot) delete next[k]
                  else next[k] = { ...assignment(bot), agent: bot.agent ?? settings.defaultAgent }
                  update(next)
                }}
              />
              <Select
                aria-label={roleNames[k] + '执行器'}
                value={agent ?? ''}
                onChange={e => change(k, (e.target.value || undefined) as Agent | undefined)}
              >
                <option value="">跟随任务</option>
                {agents.map(a => (
                  <option key={a} value={a}>
                    {names[a]}
                  </option>
                ))}
              </Select>
              {agent ? (
                <ModelField
                  key={agent}
                  sandbox={value[k]?.sandbox}
                  label={roleNames[k] + '模型'}
                  value={value[k]?.model ?? ''}
                  placeholder={
                    (value[k]?.model === undefined && !value[k]?.sandbox && settings.agents[agent].model) ||
                    'CLI 默认模型'
                  }
                  agent={agent}
                  change={m => change(k, agent, m)}
                />
              ) : (
                <input aria-label={roleNames[k] + '模型'} disabled placeholder="跟随任务模型" />
              )}
            </div>
          )
        })}
        <p className="hint">
          例如，让 Codex 负责实现，交给 Claude Code 独立审查。调研任务的第二步也使用「审查与复核」配置。
        </p>
      </div>
    </details>
  )
}
