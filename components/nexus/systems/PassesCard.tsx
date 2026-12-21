'use client'
/**
 * Systems → People → "Passes": send a pass to a guest, vendor, staff member or short-term renter;
 * set which user types may send guest passes from the app and for how long; approve re-invites of
 * expired guests. API: /api/sites/[id]/passes (lib/passes.ts, migration 248).
 * No Brivo passes (decided 2026-12-01): guests + short-term renters get a GateGuard link pass by email;
 * vendors + staff get the GateGuard Access app until the end date. Sent ONLY when someone presses Send.
 */
import React, { useCallback, useEffect, useState } from 'react'
import { type Any, Card, Field, MUTED, Note, Sheet, fmtWhen, getJson, send, type SiteCtx } from './shared'

const PASS_LABEL: Record<string, string> = { guest: 'Guest', vendor: 'Vendor', staff: 'Staff', short_term: 'Short-term renter' }
const HOST_LABEL: Record<string, string> = { resident: 'Residents', household: 'Household members', vendor: 'Vendors', staff: 'Staff', short_term: 'Short-term renters' }
const day = (d: Date) => d.toISOString().slice(0, 10)
const when = (s: string, e: string) => `${new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${new Date(e).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`

export function PassesCard({ ctx }: { ctx: SiteCtx }) {
  const { siteId, notify } = ctx
  const api = ctx.apiBase ?? `/api/sites/${siteId}`
  const [data, setData] = useState<Any | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState<Any | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [filter, setFilter] = useState<'active' | 'all'>('active')

  const load = useCallback(async () => {
    const r = await getJson(`${api}/passes`)
    if (!r.ok) { setErr(r.data.error ?? 'Couldn’t load passes.'); return }
    setErr(null); setData(r.data)
  }, [api])
  useEffect(() => { void load() }, [load])

  async function post(body: Any, ok: string) {
    setBusy(true)
    const r = await send(`${api}/passes`, 'POST', body)
    setBusy(false)
    if (!r.ok) { notify(r.data.error ?? 'Couldn’t save.', false); return false }
    notify(ok); void load(); return true
  }

  const sub = 'Send a pass to a guest, vendor, staff member or short-term renter, and set who can send guest passes from the app.'
  if (err) return <Card title="Passes" sub={sub}><Note tone={/248/.test(err) ? 'orange' : 'red'}>{err}</Note></Card>
  if (!data) return <Card title="Passes" sub={sub}><div className="sy-empty">Loading…</div></Card>
  const s = data.settings as Any
  const doors = data.doors as { id: string; name: string; guest_access: boolean; in_app: boolean }[]
  const passes = (data.passes as Any[]).filter((p) => filter === 'all' || p.status === 'active')
  const locks = data.locks as Any[]
  const guestDoors = doors.filter((d) => d.guest_access)
  const noGroups = guestDoors.length === 0

  return (
    <Card title="Passes" sub={sub}
      right={<div style={{ display: 'flex', gap: 8 }}>
        <button type="button" className="sy-b line sm" onClick={() => setShowSettings((v) => !v)}>{showSettings ? 'Close settings' : 'Settings'}</button>
        <button type="button" className="sy-b pri sm" onClick={() => setForm({ type: 'guest', first_name: '', last_name: '', email: '', phone: '', from: day(new Date()), to: day(new Date(Date.now() + 7 * 86400000)), note: '' })}>Send a pass</button>
      </div>}>
      {noGroups && !showSettings && <Note tone="orange">Pick which gates and doors guests can open — press <b>Settings</b>.</Note>}

      {showSettings && (
        <div style={{ background: '#F5F5F7', borderRadius: 12, padding: '12px 14px', marginBottom: 12, display: 'grid', gap: 14 }}>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 2 }}>Doors guests can open</div>
            <div style={{ fontSize: 12.5, color: MUTED, marginBottom: 6 }}>Tick each gate or door a guest pass opens. Short-term renters open every door that’s in the app; vendors and staff use the app.</div>
            {doors.length === 0 ? <div style={{ fontSize: 13, color: MUTED }}>No openings with a Brivo door yet — set them up in Systems → Setup → Openings.</div>
              : doors.map((d) => (
                <label key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', fontSize: 13.5, cursor: 'pointer' }}>
                  <input type="checkbox" checked={d.guest_access} disabled={busy} onChange={(e) => void post({ action: 'guest_door', opening_id: d.id, on: e.target.checked }, e.target.checked ? `Guests can open ${d.name}.` : `Guests can no longer open ${d.name}.`)} />
                  {d.name}{d.in_app ? <span style={{ color: MUTED, fontSize: 12 }}> · in app</span> : null}
                </label>
              ))}
          </div>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 2 }}>Who can send guest passes from the app</div>
            <div style={{ fontSize: 12.5, color: MUTED, marginBottom: 6 }}>Per user type: on/off, the longest pass, and how many at once.</div>
            {Object.keys(HOST_LABEL).map((t) => {
              const r = s.rules[t] ?? { allow: false, max_days: 30, max_active: 10 }
              const save = (patch: Any) => void post({ action: 'settings', rules: { [t]: { ...r, ...patch } } }, `${HOST_LABEL[t]}: saved.`)
              return (
                <div key={t} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 0', flexWrap: 'wrap', fontSize: 13.5 }}>
                  <label style={{ width: 170, display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                    <input type="checkbox" checked={r.allow} disabled={busy} onChange={(e) => save({ allow: e.target.checked })} /> {HOST_LABEL[t]}
                  </label>
                  <span style={{ color: r.allow ? undefined : MUTED }}>up to</span>
                  <select className="sy-in" style={{ width: 110 }} value={r.max_days} disabled={busy || !r.allow} onChange={(e) => save({ max_days: Number(e.target.value) })}>
                    {[1, 2, 3, 7, 14, 30, 60, 90].map((d) => <option key={d} value={d}>{d === 1 ? '1 day' : d === 7 ? '1 week' : d === 14 ? '2 weeks' : d === 30 ? '1 month' : `${d} days`}</option>)}
                  </select>
                  <span style={{ color: r.allow ? undefined : MUTED }}>· at most</span>
                  <input className="sy-in" type="number" min={1} max={100} style={{ width: 70 }} defaultValue={r.max_active} disabled={busy || !r.allow}
                    onBlur={(e) => Number(e.target.value) !== r.max_active && save({ max_active: Number(e.target.value) })} />
                  <span style={{ color: r.allow ? undefined : MUTED }}>at once</span>
                </div>
              )
            })}
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13.5, cursor: 'pointer' }}>
            <input type="checkbox" checked={s.expired_guest_lock} disabled={busy} onChange={(e) => void post({ action: 'settings', expired_guest_lock: e.target.checked }, 'Saved.')} style={{ marginTop: 3 }} />
            <span><b style={{ fontWeight: 600 }}>Lock expired guests</b><br /><span style={{ color: MUTED, fontSize: 12.5 }}>When a guest’s pass runs out, nobody can send them a new one until the office approves it below.</span></span>
          </label>
        </div>
      )}

      {locks.length > 0 && (
        <div style={{ border: '1px solid rgba(178,80,0,0.35)', borderRadius: 12, padding: '10px 14px', marginBottom: 12 }}>
          <div style={{ fontSize: 13.5, fontWeight: 600, marginBottom: 4 }}>Approve re-invite ({locks.length})</div>
          {locks.map((l) => (
            <div key={l.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0', borderTop: '1px solid rgba(0,0,0,0.06)', fontSize: 13.5 }}>
              <span style={{ flex: 1 }}>{l.guest_name || l.guest_key} <span style={{ color: MUTED, fontSize: 12.5 }}>· {l.guest_key} · pass ended {fmtWhen(l.locked_at)}{l.status === 'denied' ? ` · denied by ${l.decided_by}` : ''}</span></span>
              <button type="button" className="sy-b line sm" disabled={busy} onClick={() => void post({ action: 'lock', lock_id: l.id, decision: 'approved' }, `${l.guest_name || 'Guest'} can be sent a new pass.`)}>Approve</button>
              {l.status !== 'denied' && <button type="button" className="sy-b line sm" disabled={busy} onClick={() => { const note = window.prompt('Reason (optional)') ?? undefined; void post({ action: 'lock', lock_id: l.id, decision: 'denied', note }, 'Kept locked.') }}>Deny</button>}
            </div>
          ))}
        </div>
      )}

      <div className="sy-chips" style={{ marginBottom: 8 }}>
        <button type="button" className="sy-chip" aria-pressed={filter === 'active'} onClick={() => setFilter('active')}>Active</button>
        <button type="button" className="sy-chip" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All</button>
      </div>
      {passes.length === 0 ? <div className="sy-empty">{filter === 'active' ? 'No active passes.' : 'No passes yet.'}</div> : passes.map((p) => (
        <div key={p.id} className="sy-row">
          <div className="main">
            <div className="t">{p.first_name} {p.last_name} <span style={{ fontWeight: 400, color: MUTED }}>· {PASS_LABEL[p.pass_type]}</span></div>
            <div className="m">{when(p.starts_at, p.ends_at)} · {p.email}{p.host_kind === 'app' ? ` · from ${p.host_name}${p.unit_number ? `, Unit ${p.unit_number}` : ''}` : ` · by ${p.host_name}`}</div>
          </div>
          <span style={{ fontSize: 12, color: p.status === 'active' ? '#1A7F37' : MUTED }}>{p.status === 'active' ? 'Active' : p.status === 'expired' ? 'Ended' : 'Cancelled'}</span>
          {p.status === 'active' && <button type="button" className="sy-b line sm" style={{ marginLeft: 8 }} disabled={busy}
            onClick={() => window.confirm(`Cancel ${p.first_name}’s pass? It stops working right away.`) && void post({ action: 'cancel', pass_id: p.id }, 'Pass cancelled.')}>Cancel</button>}
        </div>
      ))}

      {form && (
        <Sheet title="Send a pass" sub={form.type === 'vendor' || form.type === 'staff' ? 'They get an email to download GateGuard Access. Their key stops at the end date.' : 'They get an email with their pass link — no app needed.'} onClose={() => setForm(null)} locked={busy}>
          <div style={{ display: 'grid', gap: 12 }}>
            <div className="sy-chips">
              {(['guest', 'vendor', 'staff', 'short_term'] as const).map((t) => <button key={t} type="button" className="sy-chip" aria-pressed={form.type === t} onClick={() => setForm({ ...form, type: t })}>{PASS_LABEL[t]}</button>)}
            </div>
            {form.type === 'guest' && noGroups && <Note tone="orange">Pick the doors guests can open in Settings first.</Note>}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <Field label="First name"><input className="sy-in" value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} /></Field>
              <Field label="Last name"><input className="sy-in" value={form.last_name} onChange={(e) => setForm({ ...form, last_name: e.target.value })} /></Field>
              <Field label="Email (the pass goes here)"><input className="sy-in" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
              <Field label="Mobile (optional)"><input className="sy-in" type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
              <Field label="Starts"><input className="sy-in" type="date" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} /></Field>
              <Field label="Ends (end of day)"><input className="sy-in" type="date" value={form.to} min={form.from} onChange={(e) => setForm({ ...form, to: e.target.value })} /></Field>
            </div>
            <Field label="Note (optional)"><input className="sy-in" value={form.note} placeholder="e.g. ABC Plumbing — unit 1247 leak" onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="sy-b line" disabled={busy} onClick={() => setForm(null)}>Cancel</button>
              <button type="button" className="sy-b pri" disabled={busy || !form.first_name || !form.email || (form.type === 'guest' && noGroups)}
                onClick={async () => {
                  const ok = await post({
                    action: 'create', type: form.type, first_name: form.first_name, last_name: form.last_name, email: form.email, phone: form.phone, note: form.note,
                    starts_at: new Date(`${form.from}T00:00:00`).toISOString(), ends_at: new Date(`${form.to}T23:59:00`).toISOString(),
                  }, `Pass sent to ${form.first_name}.`)
                  if (ok) setForm(null)
                }}>{busy ? 'Sending…' : 'Send pass'}</button>
            </div>
          </div>
        </Sheet>
      )}
    </Card>
  )
}
