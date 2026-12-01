'use client'
/**
 * Systems → People → "People in Nexus": this property's people copied from Brivo
 * (or a CSV) into Nexus — the list the resident app, invites and Access screens use.
 * Sync is read-only on Brivo and NEVER emails anyone. API: /api/sites/[id]/people.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { type Any, Card, MUTED, Note, fmtWhen, getJson, send, type SiteCtx } from './shared'

const TYPE_LABEL: Record<string, string> = { resident: 'Resident', household: 'Household', staff: 'Staff', vendor: 'Vendor', short_term: 'Short-term', other: 'Other' }
const ATTN: Record<string, string> = { no_email: 'No email', no_unit: 'No unit', duplicate_email: 'Email shared with someone else' }

/** Tiny CSV reader (quotes + commas). Header row decides the columns. */
function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []
  let cur: string[] = [], cell = '', q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (c === '"') q = false; else cell += c; continue }
    if (c === '"') q = true
    else if (c === ',') { cur.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; cur.push(cell); rows.push(cur); cur = []; cell = '' }
    else cell += c
  }
  if (cell || cur.length) { cur.push(cell); rows.push(cur) }
  const [head, ...rest] = rows.filter((r) => r.some((x) => x.trim()))
  if (!head) return []
  const keys = head.map((h) => h.trim().toLowerCase().replace(/[^a-z]+/g, '_').replace(/^_|_$/g, ''))
  const alias: Record<string, string> = { first: 'first_name', firstname: 'first_name', last: 'last_name', lastname: 'last_name', email_address: 'email', mobile: 'phone', phone_number: 'phone', unit_number: 'unit', apt: 'unit', move_in: 'starts_on', move_in_date: 'starts_on', lease_end: 'ends_on', lease_end_date: 'ends_on', person_type: 'type' }
  return rest.map((r) => Object.fromEntries(keys.map((k, i) => [alias[k] ?? k, (r[i] ?? '').trim()])))
}

export function SitePeopleCard({ ctx }: { ctx: SiteCtx }) {
  const { siteId, notify } = ctx
  const [data, setData] = useState<{ people: Any[]; counts: Any; last_sync: string | null } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [filter, setFilter] = useState<'all' | 'resident' | 'staff' | 'vendor' | 'attention'>('all')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    const p = new URLSearchParams()
    if (filter === 'attention') p.set('attention', '1'); else if (filter !== 'all') p.set('type', filter)
    const r = await getJson(`/api/sites/${siteId}/people?${p}`)
    if (!r.ok) { setErr(r.data.error ?? 'Couldn’t load people.'); return }
    setErr(null); setData(r.data as typeof data & object)
  }, [siteId, filter])
  useEffect(() => { void load() }, [load])

  async function sync() {
    setBusy(true)
    const r = await send(`/api/sites/${siteId}/people`, 'POST', { action: 'sync' })
    setBusy(false)
    const d = r.data as Any
    if (!r.ok) { notify(d.error ?? 'Sync failed.', false); return }
    notify(`Synced ${d.total} people from Brivo: ${d.added} new, ${d.removed} no longer in Brivo${d.needsAttention ? `, ${d.needsAttention} need attention` : ''}. Nobody was emailed.${d.groupsPending ? ' Units are still loading — sync again in a minute.' : ''}`)
    void load()
  }
  async function upload(file: File) {
    const rows = parseCsv(await file.text())
    if (!rows.length) { notify('That file has no rows.', false); return }
    if (!window.confirm(`Import ${rows.length} people from ${file.name}? Nobody will be emailed.`)) return
    setBusy(true)
    const r = await send(`/api/sites/${siteId}/people`, 'POST', { action: 'import', people: rows })
    setBusy(false)
    const d = r.data as Any
    notify(r.ok ? `Imported: ${d.added} added, ${d.updated} updated${d.skipped ? `, ${d.skipped} skipped (no name)` : ''}. Nobody was emailed.` : (d.error ?? 'Import failed.'), r.ok)
    void load()
  }

  const sub = 'Everyone at this property in Nexus — copied from Brivo (or a CSV). The resident app and invites use this list. Syncing never emails anyone.'
  if (err) return <Card title="People in Nexus" sub={sub}><Note tone={/246/.test(err) ? 'orange' : 'red'}>{err}</Note></Card>
  const c = data?.counts ?? {}
  const t = q.trim().toLowerCase()
  const shown = (data?.people ?? []).filter((p) => !t || `${p.first_name} ${p.last_name} ${p.email ?? ''} ${p.unit_number ?? ''}`.toLowerCase().includes(t)).slice(0, 300)

  return (
    <Card title={`People in Nexus${c.total ? ` (${c.total})` : ''}`} sub={sub}
      right={<div style={{ display: 'flex', gap: 8 }}>
        <button type="button" className="sy-b line sm" disabled={busy} onClick={() => fileRef.current?.click()}>Upload CSV</button>
        <button type="button" className="sy-b pri sm" disabled={busy} onClick={() => void sync()}>{busy ? 'Working…' : 'Sync from Brivo'}</button>
      </div>}>
      <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f) }} />
      <div style={{ fontSize: 12.5, color: MUTED, marginBottom: 10 }}>
        {data?.last_sync ? `Last synced ${fmtWhen(data.last_sync)}.` : 'Not synced yet.'} CSV columns: first_name, last_name, email, phone, unit, type, move_in, lease_end.
      </div>
      <div className="sy-chips" style={{ marginBottom: 10 }}>
        {([['all', `All ${c.total ?? 0}`], ['resident', `Residents ${c.resident ?? 0}`], ['staff', `Staff ${c.staff ?? 0}`], ['vendor', `Vendors ${c.vendor ?? 0}`], ['attention', `Needs attention ${c.attention ?? 0}`]] as const).map(([k, label]) => (
          <button key={k} type="button" className="sy-chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>{label}</button>
        ))}
      </div>
      <input className="sy-in" placeholder="Search name, email or unit" value={q} onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 8 }} />
      {!data ? <div className="sy-empty">Loading…</div>
        : shown.length === 0 ? <div className="sy-empty">{c.total ? 'No one matches.' : 'No people yet — press Sync from Brivo.'}</div>
        : shown.map((p) => (
          <div key={p.id} className="sy-row">
            <div className="main">
              <div className="t">{p.first_name} {p.last_name}{p.unit_number ? <span style={{ fontWeight: 400, color: MUTED }}> · Unit {p.unit_number}</span> : null}</div>
              <div className="m">
                {TYPE_LABEL[p.person_type] ?? p.person_type} · {p.email || 'no email'}{p.phone ? ` · ${p.phone}` : ''}
                {p.needs_attention ? <span style={{ color: '#B25000', fontWeight: 600 }}> · {ATTN[p.needs_attention] ?? p.needs_attention}</span> : null}
              </div>
            </div>
            <span style={{ fontSize: 12, color: MUTED }}>{p.invite_status === 'set_up' ? 'Has the app' : p.invite_status === 'sent' ? 'Invited' : 'Not invited'}</span>
          </div>
        ))}
      {shown.length === 300 && <div style={{ fontSize: 12.5, color: MUTED, marginTop: 6 }}>Showing the first 300 — search to narrow.</div>}
    </Card>
  )
}
