'use client'
/**
 * Systems → People → "Who can open what": the property's app doors × user types.
 * Tick who sees and opens each door in GateGuard Access (site_openings.app_types, migration 250)
 * and which doors a guest pass opens (guest_access, 249). Only openings switched "In app" are listed
 * (Systems → Setup → Openings). First step of access levels — saves as you tick.
 */
import React, { useCallback, useEffect, useState } from 'react'
import { type Any, Card, MUTED, Note, getJson, send, type SiteCtx } from './shared'

const COLS: [string, string][] = [['resident', 'Residents'], ['household', 'Household'], ['staff', 'Staff'], ['vendor', 'Vendors'], ['short_term', 'Short-term'], ['guest', 'Guests']]
const ALL = ['resident', 'household', 'staff', 'vendor', 'short_term']

export function AccessGridCard({ ctx }: { ctx: SiteCtx }) {
  const { siteId, notify } = ctx
  const [rows, setRows] = useState<{ id: string; name: string; types: string[]; guest: boolean }[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const r = await getJson(`/api/sites/${siteId}/openings`)
    if (!r.ok) { setErr(r.data.error ?? 'Couldn’t load doors.'); return }
    const flags = (r.data.app_flags ?? null) as Record<string, Any> | null
    if (!flags) { setErr('Needs migrations 245–250.'); return }
    if (Object.values(flags).some((f) => f.app_types === null)) { setErr('Run migration 250 to choose who can open each door.'); return }
    setErr(null)
    setRows((r.data.openings as Any[]).filter((o) => flags[o.id]?.in_resident_app)
      .map((o) => ({ id: o.id, name: o.name, types: flags[o.id].app_types ?? ALL, guest: flags[o.id].guest_access === true })))
  }, [siteId])
  useEffect(() => { void load() }, [load])

  async function toggle(row: { id: string; name: string; types: string[]; guest: boolean }, col: string) {
    const body: Any = { action: 'access', opening_id: row.id }
    if (col === 'guest') body.guest_access = !row.guest
    else body.app_types = row.types.includes(col) ? row.types.filter((t) => t !== col) : [...row.types, col]
    setBusy(true)
    const r = await send(`/api/sites/${siteId}/openings`, 'POST', body)
    setBusy(false)
    if (!r.ok) { notify(r.data.error ?? 'Couldn’t save.', false); return }
    void load()
  }

  const sub = 'Tick who can see and open each door in the app. Guests = the doors a guest pass opens. Saves as you tick; the app updates on its next refresh.'
  if (err) return <Card title="Who can open what" sub={sub}><Note tone="orange">{err}</Note></Card>
  if (!rows) return <Card title="Who can open what" sub={sub}><div className="sy-empty">Loading…</div></Card>
  return (
    <Card title="Who can open what" sub={sub}>
      {rows.length === 0 ? <div className="sy-empty">No doors are in the app yet — switch them on in Systems → Setup → Openings.</div> : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left', padding: '6px 8px', fontWeight: 600 }}>Door</th>
                {COLS.map(([k, l]) => <th key={k} style={{ padding: '6px 8px', fontWeight: 600, color: k === 'guest' ? '#1665D8' : undefined }}>{l}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} style={{ borderTop: '1px solid rgba(0,0,0,0.08)' }}>
                  <td style={{ padding: '8px' }}>{r.name}</td>
                  {COLS.map(([k, l]) => {
                    const on = k === 'guest' ? r.guest : r.types.includes(k)
                    return (
                      <td key={k} style={{ textAlign: 'center', padding: '8px' }}>
                        <input type="checkbox" checked={on} disabled={busy} aria-label={`${l} can open ${r.name}`} onChange={() => void toggle(r, k)} style={{ width: 17, height: 17 }} />
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ fontSize: 12.5, color: MUTED, marginTop: 8 }}>A person’s type comes from People in Nexus (Brivo groups or CSV). Anyone not on the list counts as a resident.</div>
        </div>
      )}
    </Card>
  )
}
