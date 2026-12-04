'use client'
/**
 * Systems → Doors & gates → Gate Watch → Who gets alerts.
 * One list per property: each person gets email and/or text, for all gates (incl. gates
 * added later) or the gates you tick, and optionally the "closed again" message.
 * info@gateguard.co always gets every alert. Only Gate Guard admins can change it;
 * people who can set up gates see it read-only. API: /api/sites/[id]/gates
 * (contact_save / contact_delete / contact_test). Engine: recipientsFor() in lib/gate-watch.ts.
 */
import React, { useState } from 'react'
import { type Any, BLUE, Card, GREEN, MUTED, Note, RED, send, type Notify } from './shared'

export type AlertsInfo = { ready: boolean; error: string | null; always: string; contacts: Any[]; can_edit: boolean }

const CSS = `
.ga-wrap{overflow-x:auto;margin:0 -4px;padding:0 4px}
.ga-t{border-collapse:separate;border-spacing:0;width:100%;font-size:13px}
.ga-t th{font-size:11.5px;font-weight:600;color:${MUTED};text-align:center;padding:6px 8px;border-bottom:1px solid rgba(0,0,0,.08);white-space:nowrap}
.ga-t th:first-child,.ga-t td:first-child{text-align:left;position:sticky;left:0;background:#fff;z-index:1;min-width:190px;max-width:260px}
.ga-t td{padding:8px;border-bottom:1px solid rgba(0,0,0,.06);text-align:center;vertical-align:middle}
.ga-t tr:last-child td{border-bottom:0}
.ga-t input[type=checkbox]{width:18px;height:18px;accent-color:${BLUE};cursor:pointer;margin:0}
.ga-t input[type=checkbox]:disabled{cursor:default;opacity:.35}
.ga-who b{display:block;font-weight:600;font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ga-who span{display:block;font-size:12px;color:${MUTED};overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ga-x{border:0;background:none;color:${MUTED};cursor:pointer;font-size:12px;padding:4px 6px;border-radius:6px;font-family:inherit}
.ga-x:hover{background:rgba(0,0,0,.05);color:${RED}}
.ga-add{display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:8px;margin-top:12px;align-items:center}
.ga-fixed td{color:${MUTED}}
@media (max-width:700px){.ga-add{grid-template-columns:1fr}.ga-t th:first-child,.ga-t td:first-child{min-width:150px}}
`

const yes = <span aria-label="Yes" style={{ color: GREEN, fontWeight: 700 }}>✓</span>
const no = <span aria-label="No" style={{ color: '#C7C7CC' }}>—</span>

export function GateAlertContacts({ siteId, gates, alerts, notify, onChanged }: { siteId: string; gates: Any[]; alerts: AlertsInfo; notify: Notify; onChanged: () => void }) {
  const [rows, setRows] = useState<Any[]>(alerts.contacts)
  const [busy, setBusy] = useState<string | null>(null)
  const [edit, setEdit] = useState<Any | null>(null)            // the row being renamed / readdressed
  const [add, setAdd] = useState({ name: '', email: '', phone: '' })
  React.useEffect(() => { setRows(alerts.contacts) }, [alerts.contacts])
  const can = alerts.can_edit && alerts.ready
  const list = gates.filter(g => g.id)

  async function save(c: Any, patch: Any, okMsg?: string) {
    const next = { ...c, ...patch }
    setBusy(c.id ?? 'new')
    const r = await send(`/api/sites/${siteId}/gates`, 'POST', {
      action: 'contact_save', contact_id: c.id ?? undefined, name: next.name, email: next.email, phone: next.phone,
      send_email: next.send_email, send_text: next.send_text, send_closed: next.send_closed, all_gates: next.all_gates, gate_ids: next.gate_ids ?? [],
    })
    setBusy(null)
    if (!r.ok) { notify(r.data.error || 'Couldn’t save.', false); return false }
    setRows(x => c.id ? x.map(y => (y.id === c.id ? r.data.contact : y)) : [...x, r.data.contact])
    if (okMsg) notify(okMsg)
    onChanged()
    return true
  }
  async function remove(c: Any) {
    if (!window.confirm(`Stop sending gate alerts to ${c.name || c.email || c.phone}?`)) return
    setBusy(c.id)
    const r = await send(`/api/sites/${siteId}/gates`, 'POST', { action: 'contact_delete', contact_id: c.id })
    setBusy(null)
    if (!r.ok) { notify(r.data.error || 'Couldn’t remove.', false); return }
    setRows(x => x.filter(y => y.id !== c.id)); notify('Removed.'); onChanged()
  }
  async function test(c: Any) {
    setBusy(c.id)
    const r = await send(`/api/sites/${siteId}/gates`, 'POST', { action: 'contact_test', contact_id: c.id })
    setBusy(null)
    notify(r.ok ? `Test sent to ${c.name || 'them'} by ${[r.data.email ? 'email' : null, r.data.text ? 'text' : null].filter(Boolean).join(' and ')}.` : (r.data.error || 'The test didn’t send.'), r.ok)
  }
  function toggleGate(c: Any, gid: string) {
    const ids: string[] = c.gate_ids ?? []
    const next = ids.includes(gid) ? ids.filter(x => x !== gid) : [...ids, gid]
    if (!next.length) { notify('Pick at least one gate, or tick All gates.', false); return }
    void save(c, { all_gates: false, gate_ids: next })
  }
  async function addPerson() {
    const email = add.email.trim(), phone = add.phone.trim()
    const ok = await save({}, { name: add.name.trim(), email, phone, send_email: !!email, send_text: !!phone, send_closed: true, all_gates: true, gate_ids: [] }, `${add.name.trim() || email || phone} added — they get alerts for all gates.`)
    if (ok) setAdd({ name: '', email: '', phone: '' })
  }

  const box = (on: boolean, onChange: () => void, label: string, disabled = false) => can
    ? <input type="checkbox" checked={on} disabled={disabled || !!busy} onChange={onChange} aria-label={label} />
    : (on ? yes : no)

  return (
    <Card title="Who gets alerts"
      sub={`Gate left-open alerts${list.length ? ` for the ${list.length} gate${list.length === 1 ? '' : 's'} here` : ''}. ${alerts.always} always gets every alert.${can ? '' : alerts.can_edit ? '' : ' Only Gate Guard admins can change this list.'}`}>
      <style>{CSS}</style>
      {!alerts.ready && <div style={{ marginBottom: 10 }}><Note tone="orange">The alert list needs database update 252. Until it’s run, alerts go to the emails and numbers in each gate’s setup.</Note></div>}
      {alerts.error && <div style={{ marginBottom: 10 }}><Note tone="red">{alerts.error}</Note></div>}
      <div className="ga-wrap">
        <table className="ga-t">
          <thead><tr>
            <th scope="col">Person</th><th scope="col">Email</th><th scope="col">Text</th><th scope="col" title="Also send a message when the gate closes again">Closed msg</th><th scope="col">All gates</th>
            {list.map(g => <th key={g.id} scope="col" title={g.label}>{String(g.label).length > 14 ? `${String(g.label).slice(0, 13)}…` : g.label}</th>)}
            {can && <th scope="col"><span className="tk-sr" style={{ position: 'absolute', left: -9999 }}>Actions</span></th>}
          </tr></thead>
          <tbody>
            <tr className="ga-fixed">
              <td><div className="ga-who"><b>Gate Guard</b><span>{alerts.always} · always</span></div></td>
              <td>{yes}</td><td>{no}</td><td>{yes}</td><td>{yes}</td>
              {list.map(g => <td key={g.id}>{yes}</td>)}
              {can && <td />}
            </tr>
            {rows.map(c => {
              const editing = edit?.id === c.id
              const ed: Any = edit ?? {}
              const gateIds: string[] = c.gate_ids ?? []
              const who = c.name || c.email || c.phone
              return (
                <tr key={c.id}>
                  <td>
                    {editing ? (
                      <div style={{ display: 'grid', gap: 4 }}>
                        <input className="sy-in" style={{ height: 30 }} value={ed.name ?? ''} onChange={e => setEdit({ ...ed, name: e.target.value })} placeholder="Name" aria-label="Name" />
                        <input className="sy-in" style={{ height: 30 }} value={ed.email ?? ''} onChange={e => setEdit({ ...ed, email: e.target.value })} placeholder="Email" aria-label="Email" inputMode="email" />
                        <input className="sy-in" style={{ height: 30 }} value={ed.phone ?? ''} onChange={e => setEdit({ ...ed, phone: e.target.value })} placeholder="Mobile for texts" aria-label="Mobile" inputMode="tel" />
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button type="button" className="sy-b pri sm" disabled={!!busy} onClick={async () => { if (await save(c, { name: ed.name, email: ed.email, phone: ed.phone, send_email: !!ed.email?.trim() && (c.send_email || !c.email), send_text: !!ed.phone?.trim() && (c.send_text || !c.phone) }, 'Saved.')) setEdit(null) }}>Save</button>
                          <button type="button" className="sy-b line sm" onClick={() => setEdit(null)}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <div className="ga-who">
                        <b>{c.name || who}</b>
                        <span>{[c.email, c.phone].filter(Boolean).join(' · ')}</span>
                      </div>
                    )}
                  </td>
                  <td>{c.email ? box(!!c.send_email, () => void save(c, { send_email: !c.send_email }), `Email ${who}`) : no}</td>
                  <td>{c.phone ? box(!!c.send_text, () => void save(c, { send_text: !c.send_text }), `Text ${who}`) : no}</td>
                  <td>{box(!!c.send_closed, () => void save(c, { send_closed: !c.send_closed }), `Send ${who} the closed message`)}</td>
                  <td>{box(!!c.all_gates, () => void save(c, c.all_gates ? { all_gates: false, gate_ids: list.map(g => g.id) } : { all_gates: true, gate_ids: [] }), `${who}: all gates`)}</td>
                  {list.map(g => <td key={g.id}>{box(!!c.all_gates || gateIds.includes(g.id), () => toggleGate(c, g.id), `${who}: ${g.label}`, !!c.all_gates)}</td>)}
                  {can && <td style={{ whiteSpace: 'nowrap' }}>
                    {!editing && <button type="button" className="ga-x" style={{ color: BLUE }} disabled={!!busy} onClick={() => void test(c)}>{busy === c.id ? '…' : 'Send test'}</button>}
                    {!editing && <button type="button" className="ga-x" onClick={() => setEdit({ id: c.id, name: c.name ?? '', email: c.email ?? '', phone: c.phone ?? '' })} aria-label={`Edit ${who}`}>Edit</button>}
                    {!editing && <button type="button" className="ga-x" disabled={!!busy} onClick={() => void remove(c)} aria-label={`Remove ${who}`}>Remove</button>}
                  </td>}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {!rows.length && <div style={{ fontSize: 13, color: MUTED, marginTop: 8 }}>No one else yet — only {alerts.always} gets alerts at this property.</div>}
      {can && (
        <form className="ga-add" onSubmit={e => { e.preventDefault(); void addPerson() }}>
          <input className="sy-in" value={add.name} onChange={e => setAdd({ ...add, name: e.target.value })} placeholder="Name (e.g. Maria, property manager)" aria-label="New person's name" />
          <input className="sy-in" value={add.email} onChange={e => setAdd({ ...add, email: e.target.value })} placeholder="Email" aria-label="New person's email" inputMode="email" />
          <input className="sy-in" value={add.phone} onChange={e => setAdd({ ...add, phone: e.target.value })} placeholder="Mobile for texts (optional)" aria-label="New person's mobile" inputMode="tel" />
          <button type="submit" className="sy-b pri" disabled={!!busy || (!add.email.trim() && !add.phone.trim())}>Add person</button>
        </form>
      )}
      {can && <div style={{ fontSize: 12, color: MUTED, marginTop: 8 }}>New people get every gate by email (and text if you add a mobile), including the closed message. Untick anything they don’t need.</div>}
    </Card>
  )
}
