'use client'
/**
 * /pass/[token] — a guest's GateGuard pass. Open on the phone at the gate, tap a door to open it.
 * No app, no sign-in: the link is the pass. Works from start to end date; the office can cancel it.
 */
import { useCallback, useEffect, useState } from 'react'
import { useParams } from 'next/navigation'

const NAVY = '#0A192F'
const BLUE = '#1665D8'
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", Inter, system-ui, sans-serif'

type View = { first_name: string; property: string; office_phone: string | null; starts_at: string; ends_at: string; state: 'active' | 'not_yet' | 'ended' | 'cancelled'; doors: { id: string; name: string }[] }

const when = (iso: string) => new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export default function PassPage() {
  const { token } = useParams<{ token: string }>()
  const [v, setV] = useState<View | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [door, setDoor] = useState<Record<string, { s: 'opening' | 'opened' | 'error'; msg?: string }>>({})

  const load = useCallback(async () => {
    const r = await fetch(`/api/pass/${token}`, { cache: 'no-store' })
    const d = await r.json().catch(() => ({}))
    if (!r.ok) { setErr(d.error ?? 'This pass isn’t valid.'); return }
    setV(d)
  }, [token])
  useEffect(() => { void load() }, [load])

  async function open(id: string) {
    setDoor((x) => ({ ...x, [id]: { s: 'opening' } }))
    const r = await fetch(`/api/pass/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ opening_id: id }) })
    const d = await r.json().catch(() => ({}))
    setDoor((x) => ({ ...x, [id]: r.ok ? { s: 'opened' } : { s: 'error', msg: d.error ?? 'Try again.' } }))
    if (!r.ok) void load()
    setTimeout(() => setDoor((x) => { const n = { ...x }; delete n[id]; return n }), 4000)
  }

  const msg = v?.state === 'not_yet' ? `Your pass starts ${when(v.starts_at)}.` : v?.state === 'ended' ? 'This pass has ended. Ask your host for a new one.' : v?.state === 'cancelled' ? 'This pass was cancelled. Contact your host.' : null

  return (
    <div style={{ minHeight: '100vh', background: NAVY, fontFamily: FONT, color: '#fff' }}>
      <div style={{ maxWidth: 460, margin: '0 auto', padding: '28px 20px 40px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-sm.png" alt="" width={36} height={36} />
          <span style={{ fontSize: 12, letterSpacing: 2, opacity: 0.7, fontWeight: 600 }}>GATEGUARD</span>
        </div>
        {err ? (
          <div style={{ marginTop: 40, fontSize: 22, fontWeight: 600 }}>{err}</div>
        ) : !v ? (
          <div style={{ marginTop: 40, opacity: 0.7 }}>Loading your pass…</div>
        ) : (
          <>
            <div style={{ marginTop: 28, fontSize: 13, letterSpacing: 1.5, opacity: 0.65 }}>GUEST PASS</div>
            <div style={{ fontSize: 30, fontWeight: 700, lineHeight: '36px', marginTop: 4 }}>Welcome, {v.first_name}</div>
            <div style={{ opacity: 0.75, marginTop: 6 }}>{v.property}</div>
            <div style={{ opacity: 0.6, fontSize: 14, marginTop: 2 }}>Valid {when(v.starts_at)} – {when(v.ends_at)}</div>

            {msg ? (
              <div style={{ marginTop: 28, background: 'rgba(255,255,255,0.08)', borderRadius: 16, padding: 18, fontSize: 16 }}>{msg}</div>
            ) : (
              <div style={{ marginTop: 28, display: 'grid', gap: 12 }}>
                {v.doors.map((d) => {
                  const st = door[d.id]
                  return (
                    <div key={d.id} style={{ background: 'rgba(255,255,255,0.07)', borderRadius: 18, padding: 16 }}>
                      <div style={{ fontSize: 18, fontWeight: 600, marginBottom: 12 }}>{d.name}</div>
                      <button type="button" disabled={st?.s === 'opening'} onClick={() => void open(d.id)}
                        style={{ width: '100%', border: 0, borderRadius: 14, padding: '16px 0', fontSize: 17, fontWeight: 600, fontFamily: FONT, color: '#fff',
                          background: st?.s === 'opened' ? '#1E8E3E' : st?.s === 'error' ? '#B3261E' : BLUE, opacity: st?.s === 'opening' ? 0.7 : 1 }}>
                        {st?.s === 'opening' ? 'Opening…' : st?.s === 'opened' ? 'Opened ✓' : 'Tap to open'}
                      </button>
                      {st?.s === 'error' && <div style={{ marginTop: 8, fontSize: 14, color: '#FFB4AB' }}>{st.msg}</div>}
                    </div>
                  )
                })}
                {!v.doors.length && <div style={{ opacity: 0.7 }}>No doors are set up for guests yet. Contact your host.</div>}
              </div>
            )}
            <div style={{ marginTop: 28, fontSize: 13, opacity: 0.55, lineHeight: '19px' }}>
              Keep this page — the same link works every visit until your pass ends. Please don’t share it.
              {v.office_phone ? <> Questions? Call the office at <a href={`tel:${v.office_phone}`} style={{ color: '#9EC5FF' }}>{v.office_phone}</a>.</> : null}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
