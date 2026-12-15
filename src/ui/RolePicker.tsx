import { Users } from 'lucide-react'
import { roles, roleNames } from '../shared/types'
import type { Role, Roles } from '../shared/types'
import { useStudio } from './ui'
import { describeExecution } from '../shared/execution'
import { BindingFields } from './Agents'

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
  function clear(k: Role) {
    const next = { ...value }
    delete next[k]
    update(next)
  }
  const available = roles.filter(k => !allowed || allowed.has(k))
  const entries = available.filter(k => value[k])
  return (
    <details className="role-picker">
      <summary>
        <Users size={15} />
        <b className="grow">动态任务分工</b>
        <small>{entries.length ? entries.length + ' 个角色已指定' : '默认跟随任务'}</small>
      </summary>
      <div className="roles-body">
        <p className="hint">为下一批节点指定 Bot。分工优先于单项任务，已生成的节点保持原配置。</p>
        {available.map(k => (
          <details key={k} className="role-assignment">
            <summary>
              <b>{roleNames[k]}</b>
              <span className="grow" />
              <small
                className="ellipsis"
                title={value[k] ? describeExecution(settings, value[k]) : undefined}
              >
                {value[k]
                  ? [value[k]?.bot?.name, describeExecution(settings, value[k])].filter(Boolean).join(' · ')
                  : '跟随任务'}
              </small>
            </summary>
            <BindingFields
              value={value[k] ?? {}}
              compact
              quick={false}
              prefix={roleNames[k]}
              emptyBot="按任务与职责"
              modelLabel={roleNames[k] + '模型'}
              update={v => {
                if (!v.agent) return clear(k)
                update({ ...value, [k]: { ...v, agent: v.agent } })
              }}
            />
            {value[k] && (
              <button
                type="button"
                className="text-action"
                aria-label={roleNames[k] + '恢复跟随任务'}
                onClick={() => clear(k)}
              >
                恢复跟随任务
              </button>
            )}
          </details>
        ))}
        <p className="hint">
          {available.includes('review')
            ? '可以把实施和独立审查分配给不同的 Bot。'
            : '同一任务由一个 Bot 连续完成实施、自查和测试。'}
        </p>
      </div>
    </details>
  )
}
