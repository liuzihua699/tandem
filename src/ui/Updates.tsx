import { useEffect, useState } from 'react'
import {
  ArrowUpCircle,
  CheckCircle2,
  ChevronRight,
  Download,
  ExternalLink,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react'
import type { UpdateState, updateActions } from '../shared/updates'
import { api, Button, cn, useStudio } from './ui'
import './updates.css'

const request = (op: (typeof updateActions)[number]) => api<UpdateState>({ cmd: 'updates', op })
function useUpdate() {
  const [state, set] = useState<UpdateState>()
  useEffect(() => {
    let pending = true
    const off = window.tandem.listen(n => {
      if (n.kind !== 'updates') return
      pending = false
      set(n.state)
    })
    void request('state').then(value => {
      if (pending) set(value)
    })
    return () => {
      pending = false
      off()
    }
  }, [])
  return state
}
const percent = (s: UpdateState) => Math.floor((100 * (s.received ?? 0)) / (s.size || 1))
const size = (n = 0) => (n / 1024 / 1024).toFixed(1) + ' MB'

export function SidebarUpdate() {
  const { open } = useStudio()
  const s = useUpdate()
  if (!s || (!s.latest && !s.rolledBack)) return null
  const busy = s.phase === 'preparing' || s.phase === 'restarting'
  const text =
    s.phase === 'downloading'
      ? '正在下载 · ' + percent(s) + '%'
      : busy
        ? '正在更新'
        : s.rolledBack
          ? '已恢复原版本'
          : s.phase === 'ready'
            ? '重启并更新'
            : '更新到 ' + s.latest
  return (
    <button
      className="nav-row desktop-upgrade"
      title={text}
      aria-label={text}
      onClick={() => open({ name: 'settings', tab: 'desktop' })}
    >
      {busy ? <LoaderCircle size={17} className="spin" /> : <ArrowUpCircle size={17} />}
      <span>{text}</span>
      <ChevronRight className="desktop-upgrade-arrow" size={14} />
    </button>
  )
}

export function UpdatePanel({
  automatic,
  change,
  locked,
}: {
  automatic: boolean
  change: (value: boolean) => void
  locked: boolean
}) {
  const s = useUpdate()
  const { confirm } = useStudio()
  if (!s) return null
  const { phase, latest } = s
  const active = phase === 'checking' || phase === 'preparing' || phase === 'restarting'
  const downloading = phase === 'downloading'
  const ready = phase === 'ready'
  const available = phase === 'available'
  const showAction = ready || available
  const checked = s.checkedAt
    ? new Date(s.checkedAt).toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : ''
  const note = !s.supported
    ? '请使用 Windows x64 免安装版进行应用内更新。'
    : {
        idle: automatic
          ? '启动时和每 6 小时检查正式版，更新前会征求你的确认。'
          : '已关闭自动检查，仍可手动检查正式版。',
        checking: '正在检查 GitHub 上的正式版…',
        current: '已是最新版本 · ' + checked + ' 检查',
        available: '可更新到 ' + latest + ' · ' + size(s.size),
        downloading: '正在下载 ' + latest + ' · ' + size(s.received) + ' / ' + size(s.size),
        ready: latest + ' 已下载，签名和文件校验通过。',
        preparing: '正在用临时数据试启动新版，请保持工作台打开。',
        restarting: '即将重启并安装 ' + latest + '…',
        error: '检查更新失败',
      }[phase]
  async function apply() {
    if (
      await confirm({
        title: '更新到 Tandem ' + latest + '？',
        body:
          (ready ? '' : '下载并校验后，') +
          'Tandem 会自动重启。请先保存正在编辑的内容。需求、会话和设置会保留。\n\n如果有任务开始运行，更新会等你下次点击。',
        ok: ready ? '重启并更新' : '下载并自动重启',
      })
    )
      await request('apply')
  }
  const Status = active
    ? LoaderCircle
    : phase === 'error'
      ? TriangleAlert
      : ready
        ? ShieldCheck
        : phase === 'current'
          ? CheckCircle2
          : ArrowUpCircle
  return (
    <section className={cn('desktop-update', latest && 'has-release')} aria-label="应用更新">
      <div className="update-top">
        <span className="update-icon">
          <Status size={19} className={active ? 'spin' : ''} />
        </span>
        <div className="update-info">
          <strong>
            Tandem <span>{s.current}</span>
          </strong>
          <div role="status">{s.rolledBack ? '新版未能启动，已恢复原版本。' : note}</div>
        </div>
        <div className="update-actions">
          {showAction && (
            <Button className="primary small" disabled={locked} onClick={apply}>
              {ready ? <RotateCcw size={14} /> : <Download size={14} />}
              {ready ? '重启并更新' : '立即更新'}
            </Button>
          )}
          {downloading && (
            <Button className="small" onClick={() => request('cancel')}>
              取消下载
            </Button>
          )}
          {s.supported && !active && !showAction && !downloading && (
            <Button className="small" onClick={() => request('check')}>
              <RefreshCw size={13} />
              {phase === 'error' ? '重试' : '检查更新'}
            </Button>
          )}
        </div>
      </div>
      {downloading && (
        <div className="update-progress">
          <progress value={s.received ?? 0} max={s.size} />
          <span>{percent(s)}%</span>
        </div>
      )}
      {s.message && !s.rolledBack && (
        <div className="update-problem" role="alert">
          {s.message}
        </div>
      )}
      {showAction && locked && <div className="update-problem">请先保存设置，再重启更新。</div>}
      <div className="update-bottom">
        {s.supported && (
          <label className="update-toggle">
            <input
              type="checkbox"
              role="switch"
              checked={automatic}
              onChange={e => change(e.target.checked)}
            />
            自动检查更新
          </label>
        )}
        <span className="grow" />
        {available && (
          <button className="text-action" onClick={() => request('download')}>
            仅下载
          </button>
        )}
        {showAction && (
          <button className="text-action" onClick={() => request('check')}>
            重新检查
          </button>
        )}
        <button className="text-action" onClick={() => request('open')}>
          发布说明
          <ExternalLink size={12} />
        </button>
      </div>
    </section>
  )
}
