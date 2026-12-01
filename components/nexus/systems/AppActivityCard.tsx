'use client'
/**
 * Systems → People → "App & pass activity": every door opened from GateGuard Access or a guest pass,
 * refused tries (with the reason), and pass / access changes. API: /api/sites/[id]/app-activity.
 */
import React, { useCallback, useEffect, useState } from 'react'
import { type Any, Card, MUTED, fmtWhen, getJson, type SiteCtx } from './shared'

export function AppActivityCard({ ctx }: { ctx: SiteCtx }) {
  const { siteId } = ctx
  const [rows, setRows] = useState<Any[] | null>(null)
  const [days, setDays] = useState(7)
  const [filter, setFilter] = useState<'all' | 'app' | 'pass' | 'refused'>('all')

  const load = useCallback(async () => {
    const r = await getJson(`/api/sites/${siteId}/app-activity?days=${days}`)
    setRows(r.ok ? (r.data.rows as Any[]) : [])
  }, [siteId, days])
  useEffect(() => { void load() }, [load])

  const shown = (rows ?? []).filter((r) => filter === 'all' || (filter === 'refused' ? r.result === 'denied' || r.result === 'error' : r.source === filter)).slice(0, 200)
  return (
    <Card title="App & pass activity" sub="Every door opened from the app or a guest pass, tries that were refused (and why), and pass / access changes."
      right={<button type="button" className="sy-b line sm" onClick={() => void load()}>Refresh</button>}>
      <div className="sy-chips" style={{ marginBottom: 8 }}>
        {([['all', 'All'], ['app', 'App'], ['pass', 'Guest passes'], ['refused', 'Refused']] as const).map(([k, l]) => <button key={k} type="button" className="sy-chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>)}
        <span style={{ width: 12 }} />
        {[1, 7, 30].map((d) => <button key={d} type="button" className="sy-chip" aria-pressed={days === d} onClick={() => setDays(d)}>{d === 1 ? 'Today' : `${d} days`}</button>)}
      </div>
      {!rows ? <div className="sy-empty">Loading…</div> : shown.length === 0 ? <div className="sy-empty">Nothing yet.</div> : shown.map((r) => (
        <div key={r.id} className="sy-row">
          <div className="main">
            <div className="t">
              {r.source === 'change' ? r.what : <>{r.who}{r.unit ? <span style={{ fontWeight: 400, color: MUTED }}> · Unit {r.unit}</span> : null} <span style={{ fontWeight: 400 }}>{r.result === 'opened' ? 'opened' : 'tried'} {r.what}</span></>}
            </div>
            <div className="m">{r.source === 'app' ? 'GateGuard Access app' : r.source === 'pass' ? 'Guest pass' : r.who}{r.detail ? <span style={{ color: '#B3261E' }}> · {r.detail}</span> : null}</div>
          </div>
          <span style={{ fontSize: 12, color: r.result === 'opened' ? '#1A7F37' : r.result === 'info' ? MUTED : '#B3261E', whiteSpace: 'nowrap' }}>
            {r.result === 'opened' ? 'Opened' : r.result === 'denied' ? 'Refused' : r.result === 'error' ? 'Error' : ''} · {fmtWhen(r.at)}
          </span>
        </div>
      ))}
    </Card>
  )
}
