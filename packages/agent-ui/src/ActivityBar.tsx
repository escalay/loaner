import { statsLine, type Machine } from '@unkernel-agent/machine'
import { useEffect, useState } from 'react'

const POLL_MS = 2_000

/** What the agent's machine is doing while a command runs; nothing while it is idle. */
export const useActivity = (machine: Machine) => {
  const [running, setRunning] = useState<{ cmd: string; since: number } | null>(null)
  const [line, setLine] = useState('')
  const [now, setNow] = useState(Date.now())

  useEffect(
    () =>
      machine.on((event) => {
        if (event.type === 'run.start') setRunning({ cmd: event.cmd, since: Date.now() })
        if (event.type === 'run.end') {
          setRunning(null)
          setLine('')
        }
      }),
    [machine],
  )

  useEffect(() => {
    if (!running) return
    let alive = true
    const tick = async () => {
      setNow(Date.now())
      const stats = await machine.stats().catch(() => null)
      if (alive && stats) setLine(statsLine(stats))
    }
    void tick()
    const timer = setInterval(() => void tick(), POLL_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [machine, running])

  return running ? { cmd: running.cmd, seconds: Math.round((now - running.since) / 1000), line } : null
}

/** A slim bar over the chat: the running command, how long it has run, and the machine's CPU, memory and top process. */
export const ActivityBar = ({ machine, colorScheme }: { machine: Machine; colorScheme: 'light' | 'dark' }) => {
  const activity = useActivity(machine)
  if (!activity) return null
  const dark = colorScheme === 'dark'
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        display: 'flex',
        gap: 8,
        alignItems: 'center',
        padding: '6px 12px',
        fontSize: 12,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        borderBottom: `1px solid ${dark ? '#2a2a2a' : '#e5e5e5'}`,
        background: dark ? '#141414' : '#fafafa',
        color: dark ? '#d4d4d4' : '#404040',
        minWidth: 0,
      }}
    >
      <span aria-hidden="true" style={{ color: '#f0a54a' }}>●</span>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 35%', minWidth: 0 }} title={activity.cmd}>
        {activity.cmd}
      </span>
      <span style={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.7 }} title={activity.line}>
        {activity.seconds}s{activity.line ? ` · ${activity.line}` : ''}
      </span>
    </div>
  )
}
