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
  const [rows, setRows] = useState<{ id: string; name: string; types: string[]; guest: boolean; cam: string | null }[] | null>(null)
  const [cams, setCams] = useState<{ key: string; name: string; provider: string }[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<{ type: string; data: Any | null; err?: string } | null>(null)
  const [failed, setFailed] = useState<Record<string, string>>({})

  async function showPreview(type: string) {
    setPreview({ type, data: null }); setFailed({})
    const r = await getJson(`/api/sites/${siteId}/app-preview?type=${type}`)
    setPreview({ type, data: r.ok ? r.data : null, err: r.ok ? undefined : (r.data.error ?? 'Couldn’t load.') })
  }
  async function why(key: string) {
    const r = await getJson(`/api/sites/${siteId}/app-preview?frame=${encodeURIComponent(key)}`)
    setFailed((f) => ({ ...f, [key]: r.data?.error ?? 'No picture' }))
  }

  const load = useCallback(async () => {
    const r = await getJson(`/api/sites/${siteId}/openings`)
    if (!r.ok) { setErr(r.data.error ?? 'Couldn’t load doors.'); return }
    const flags = (r.data.app_flags ?? null) as Record<string, Any> | null
    if (!flags) { setErr('Needs migrations 245–250.'); return }
    if (Object.values(flags).some((f) => f.app_types === null)) { setErr('Run migration 250 to choose who can open each door.'); return }
    setErr(null)
    setRows((r.data.openings as Any[]).filter((o) => flags[o.id]?.in_resident_app)
      .map((o) => ({ id: o.id, name: o.name, types: flags[o.id].app_types ?? ALL, guest: flags[o.id].guest_access === true, cam: flags[o.id].app_camera })))
  }, [siteId])
  useEffect(() => { void load() }, [load])
  useEffect(() => { void getJson(`/api/sites/${siteId}/app-preview?cameras=1`).then((r) => setCams(Array.isArray(r.data.cameras) ? r.data.cameras : [])) }, [siteId])

  async function setCamera(row: { id: string; name: string }, value: string) {
    setBusy(true)
    const r = await send(`/api/sites/${siteId}/openings`, 'POST', { action: 'access', opening_id: row.id, app_camera: value || null })
    setBusy(false)
    if (!r.ok) { notify(r.data.error ?? 'Couldn’t save.', false); return }
    notify(value === 'none' ? `${row.name}: no camera in the app.` : value ? `${row.name}: camera set.` : `${row.name}: camera picked automatically.`)
    void load()
    if (preview) void showPreview(preview.type)
  }

  async function toggle(row: { id: string; name: string; types: string[]; guest: boolean; cam: string | null }, col: string) {
    const body: Any = { action: 'access', opening_id: row.id }
    if (col === 'guest') body.guest_access = !row.guest
    else body.app_types = row.types.includes(col) ? row.types.filter((t) => t !== col) : [...row.types, col]
    setBusy(true)
    const r = await send(`/api/sites/${siteId}/openings`, 'POST', body)
    setBusy(false)
    if (!r.ok) { notify(r.data.error ?? 'Couldn’t save.', false); return }
    void load()
  }

  const sub = 'Tick who can see and open each door in the app, and pick the camera it shows (Automatic, None or a camera). Guests = the doors a guest pass opens. Saves as you go; the app updates on its next refresh.'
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
                <th style={{ textAlign: 'left', padding: '6px 8px', fontWeight: 600 }}>Camera in app</th>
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
                  <td style={{ padding: '6px 8px' }}>
                    {r.cam === null ? <span style={{ fontSize: 12, color: MUTED }}>Run migration 251</span> : (
                      <select className="sy-in" style={{ minWidth: 170 }} value={r.cam} disabled={busy} onChange={(e) => void setCamera(r, e.target.value)}>
                        <option value="">Automatic</option>
                        <option value="none">None</option>
                        {cams.map((c) => <option key={c.key} value={c.key}>{c.name}{c.provider === 'edge' ? ' (Edge)' : ''}</option>)}
                      </select>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ fontSize: 12.5, color: MUTED, marginTop: 8 }}>A person’s type comes from People in Nexus (Brivo groups or CSV). Anyone not on the list counts as a resident.</div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 12 }}>
            <span style={{ fontSize: 13, fontWeight: 600 }}>Preview the app as:</span>
            {COLS.filter(([k]) => k !== 'guest').map(([k, l]) => <button key={k} type="button" className="sy-chip" aria-pressed={preview?.type === k} onClick={() => void showPreview(k)}>{l}</button>)}
            {preview && <button type="button" className="sy-b line sm" onClick={() => setPreview(null)}>Close</button>}
          </div>
          {preview && (
            <div style={{ marginTop: 10, background: '#0A192F', borderRadius: 14, padding: 14, color: '#fff', maxWidth: 420 }}>
              {preview.err ? <div style={{ color: '#FFB4AB' }}>{preview.err}</div> : !preview.data ? <div style={{ opacity: 0.7 }}>Loading what the app gets…</div> : (
                <>
                  <div style={{ fontSize: 12, letterSpacing: 1.2, opacity: 0.6, marginBottom: 8 }}>MY ACCESS — IN THIS ORDER</div>
                  {(preview.data.doors as Any[]).length === 0 && <div style={{ opacity: 0.7 }}>No doors for this type.</div>}
                  {(preview.data.doors as Any[]).map((d, i) => (
                    <div key={d.id} style={{ background: 'rgba(255,255,255,0.07)', borderRadius: 12, padding: 10, marginBottom: 8 }}>
                      <div style={{ fontWeight: 600 }}>{i + 1}. {d.name}{d.guest_entrance ? <span style={{ opacity: 0.6, fontWeight: 400 }}> · guest entrance</span> : null}</div>
                      <div style={{ fontSize: 12, opacity: 0.65, marginTop: 2 }}>{d.camera ? `Camera: ${d.camera.name} (${d.camera.provider === 'edge' ? 'Nexus Edge' : 'Eagle Eye'})` : 'No camera matched'}</div>
                      {d.camera && (failed[d.camera.key]
                        ? <div style={{ fontSize: 12.5, color: '#FFB4AB', marginTop: 6 }}>No picture: {failed[d.camera.key]}</div>
                        // eslint-disable-next-line @next/next/no-img-element
                        : <img src={`/api/sites/${siteId}/app-preview?frame=${encodeURIComponent(d.camera.key)}`} alt="" onError={() => void why(d.camera.key)} style={{ width: '100%', borderRadius: 8, marginTop: 6, aspectRatio: '16 / 9', objectFit: 'cover', background: '#000' }} />)}
                    </div>
                  ))}
                  {(preview.data.left_out as Any[]).map((l) => <div key={l.name} style={{ fontSize: 12.5, color: '#FFD08A', marginTop: 4 }}>Not shown: {l.name} — {l.why}</div>)}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  )
}
