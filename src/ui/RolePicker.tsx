import { Users } from 'lucide-react'
import { roles, roleNames } from '../shared/types'
import type { Agent, Role, Roles } from '../shared/types'
import { useStudio } from './ui'
import { AgentSelect, BotSelect, ModelField } from './Agents'
import { assignment } from '../shared/bots'

export function RolePicker({
  value,
  update,
  allowed,
}: {
  value: Roles
  update: (v: Roles) => void
  allowed?: Set<Role | 'merge'>
}) {
  const { settings } = useStudio()
  const available = roles.filter(k => !allowed || allowed.has(k))
  const entries = available.filter(k => value[k])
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
        {available.map(k => {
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
              <AgentSelect
                label={roleNames[k] + '执行器'}
                inherit="跟随任务"
                value={agent}
                change={a => change(k, a)}
              />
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
          {available.includes('review')
            ? '可以把实施和独立审查分配给不同的 Bot。'
            : '同一任务由一个 Bot 连续完成实施、自查和测试。'}
        </p>
      </div>
    </details>
  )
}
