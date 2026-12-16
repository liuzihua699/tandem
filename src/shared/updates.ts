export const updateActions = ['state', 'check', 'download', 'cancel', 'apply', 'open'] as const
export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'current'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'preparing'
  | 'restarting'
  | 'error'
export type UpdateState = {
  current: string
  supported: boolean
  phase: UpdatePhase
  checkedAt?: number
  latest?: string
  size?: number
  received?: number
  message?: string
  rolledBack?: boolean
}
