'use client'
/**
 * Systems → People → "People in Nexus": this property's people copied from Brivo
 * (or a CSV) into Nexus — the list the resident app, invites and Access screens use.
 * Sync is read-only on Brivo and NEVER emails anyone. API: /api/sites/[id]/people.
 * Invites (Phase 3): property setting Off / Review first / Automatic; staff pick people,
 * see a preview + count, then confirm. Log = move_in_invites.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { type Any, Card, MUTED, Note, Sheet, fmtWhen, getJson, send, type SiteCtx } from './shared'

const TYPE_LABEL: Record<string, string> = { resident: 'Resident', household: 'Household', staff: 'Staff', vendor: 'Vendor', short_term: 'Short-term', guest: 'Guest', other: 'Other' }
const SKIP: Record<string, string> = { no_email: 'no email', do_not_invite: 'marked don’t invite', type_off: 'type not invited at this property', already_invited: 'already invited', has_app: 'already has the app', inactive: 'no longer here' }
const MODE: [string, string, string][] = [
  ['off', 'Off', 'Nobody gets invited from Nexus.'],
  ['review', 'Review first', 'Nothing is sent until staff press Invite. Recommended.'],
  ['auto', 'Automatic', 'New people from Brivo/CSV get invited after each sync. People already here are never auto-invited.'],
]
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
  const [inv, setInv] = useState<{ settings: Any; log: Any[] } | null>(null)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [preview, setPreview] = useState<(Any & { ids?: string[]; resend?: boolean }) | null>(null)
  const [showLog, setShowLog] = useState(false)

  const loadInv = useCallback(async () => {
    const r = await getJson(`/api/sites/${siteId}/people?view=invites`)
    if (r.ok) setInv(r.data as { settings: Any; log: Any[] })
  }, [siteId])
  useEffect(() => { void loadInv() }, [loadInv])

  async function saveSettings(patch: Any) {
    if (patch.mode === 'auto' && !window.confirm('Automatic: people who first show up AFTER now (from a Brivo sync or CSV) get an invite email automatically. Nobody already on the list is emailed. Turn on?')) return
    setBusy(true)
    const r = await send(`/api/sites/${siteId}/people`, 'POST', { action: 'settings', ...patch })
    setBusy(false)
    if (!r.ok) { notify(r.data.error ?? 'Couldn’t save.', false); return }
    notify('Invite setting saved. Nobody was emailed.')
    void loadInv()
  }
  async function askPreview(ids?: string[], resend = false) {
    setBusy(true)
    const r = await send(`/api/sites/${siteId}/people`, 'POST', { action: 'invite_preview', ids, resend })
    setBusy(false)
    if (!r.ok) { notify(r.data.error ?? 'Couldn’t check.', false); return }
    setPreview({ ...r.data, ids, resend })
  }
  async function confirmSend() {
    if (!preview) return
    setBusy(true)
    const r = await send(`/api/sites/${siteId}/people`, 'POST', { action: 'invite', ids: preview.ids, resend: preview.resend, confirm: preview.count })
    setBusy(false)
    const d = r.data as Any
    if (!r.ok) { notify(d.error ?? 'Send failed.', false); return }
    notify(`Emailed ${d.sent}${d.texted ? `, texted ${d.texted}` : ''}${d.failed?.length ? ` — ${d.failed.length} failed: ${d.failed.map((f: Any) => `${f.name} (${f.error})`).join('; ')}` : ''}.`, !d.failed?.length)
    setPreview(null); setSel(new Set())
    void load(); void loadInv()
  }
  async function setAccess(p: Any, on: boolean) {
    if (!on && !window.confirm(`Remove ${p.first_name}’s access now? Their app key stops right away, and their guest passes and invites are cancelled.`)) return
    setBusy(true)
    const r = await send(`/api/sites/${siteId}/people`, 'POST', { action: on ? 'restore_access' : 'remove_access', ids: [p.id] })
    setBusy(false)
    const d = r.data as Any
    if (!r.ok) { notify(d.error ?? 'Couldn’t change access.', false); return }
    notify(on ? `${p.first_name}’s app key is back on.` : `${p.first_name}’s access removed${d.passes ? ` and ${d.passes} guest pass${d.passes === 1 ? '' : 'es'} cancelled` : ''}.`)
    void load(); void loadInv()
  }

  async function rowAction(action: 'text' | 'cancel' | 'do_not_invite', p: Any) {
    if (action === 'text' && !window.confirm(`Text ${p.first_name} their setup link at ${p.phone}?`)) return
    setBusy(true)
    const r = await send(`/api/sites/${siteId}/people`, 'POST', action === 'text' ? { action, id: p.id } : { action, ids: [p.id], value: !p.do_not_invite })
    setBusy(false)
    if (!r.ok) { notify(r.data.error ?? 'Couldn’t do that.', false); return }
    notify(action === 'text' ? `Texted ${p.first_name}.` : action === 'cancel' ? `Cancelled ${p.first_name}’s invite — the link no longer works.` : p.do_not_invite ? `${p.first_name} can be invited again.` : `${p.first_name} won’t be invited.`)
    void load(); void loadInv()
  }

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
    notify(`Synced ${d.total} people from Brivo: ${d.added} new, ${d.removed} no longer in Brivo${d.needsAttention ? `, ${d.needsAttention} need attention` : ''}. ${d.auto_invited ? `Automatic invites sent to ${d.auto_invited} new people.` : 'Nobody was emailed.'}${d.groupsPending ? ' Units are still loading — sync again in a minute.' : ''}`)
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
      {inv && (
        <div style={{ background: '#F5F5F7', borderRadius: 12, padding: '12px 14px', marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13.5, fontWeight: 600, marginRight: 4 }}>App invites</span>
            {MODE.map(([k, label, tip]) => (
              <button key={k} type="button" className="sy-chip" title={tip} aria-pressed={inv.settings.mode === k} disabled={busy} onClick={() => inv.settings.mode !== k && void saveSettings({ mode: k })}>{label}</button>
            ))}
            <button type="button" className="sy-b line sm" style={{ marginLeft: 'auto' }} onClick={() => setShowLog((v) => !v)}>{showLog ? 'Hide log' : `Invite log (${inv.log.length})`}</button>
          </div>
          <div style={{ fontSize: 12.5, color: MUTED, margin: '6px 0' }}>{MODE.find((m) => m[0] === inv.settings.mode)?.[2]}</div>
          {inv.settings.mode !== 'off' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12.5 }}>
              <span style={{ color: MUTED }}>“Invite everyone” includes:</span>
              {(['resident', 'household', 'staff', 'vendor', 'short_term'] as const).map((t) => {
                const on = (inv.settings.types as string[]).includes(t)
                return <button key={t} type="button" className="sy-chip" aria-pressed={on} disabled={busy} onClick={() => void saveSettings({ types: on ? inv.settings.types.filter((x: string) => x !== t) : [...inv.settings.types, t] })}>{TYPE_LABEL[t]}</button>
              })}
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, marginLeft: 8, cursor: 'pointer' }}>
                <input type="checkbox" checked={inv.settings.text} disabled={busy} onChange={(e) => void saveSettings({ text: e.target.checked })} /> Also text the link
              </label>
            </div>
          )}
          {inv.settings.mode !== 'off' && (
            <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              <button type="button" className="sy-b pri sm" disabled={busy || !sel.size} onClick={() => void askPreview([...sel])}>Invite selected{sel.size ? ` (${sel.size})` : ''}</button>
              <button type="button" className="sy-b line sm" disabled={busy || !sel.size} onClick={() => void askPreview([...sel], true)}>Resend to selected</button>
              <button type="button" className="sy-b line sm" disabled={busy} onClick={() => void askPreview()}>Invite everyone not invited yet…</button>
              {sel.size > 0 && <button type="button" className="sy-b line sm" onClick={() => setSel(new Set())}>Clear selection</button>}
            </div>
          )}
          {showLog && (
            <div style={{ marginTop: 10, maxHeight: 280, overflow: 'auto', background: '#fff', borderRadius: 10, padding: '4px 12px' }}>
              {inv.log.length === 0 ? <div className="sy-empty">No invites yet.</div> : inv.log.map((l: Any) => (
                <div key={l.id} style={{ display: 'flex', gap: 10, padding: '7px 0', borderTop: '1px solid rgba(0,0,0,0.06)', fontSize: 12.5 }}>
                  <span style={{ flex: 1, minWidth: 0 }}><b style={{ fontWeight: 600 }}>{l.first_name} {l.last_name}</b> · {l.email}{l.unit_number ? ` · Unit ${l.unit_number}` : ''}</span>
                  <span style={{ color: MUTED, whiteSpace: 'nowrap' }}>
                    {l.status === 'complete' ? `Set up ${fmtWhen(l.completed_at)}` : l.status === 'cancelled' ? 'Cancelled' : `Emailed ${l.sent_count}× · last ${fmtWhen(l.last_sent_at)}`}{l.texted_at ? ' · texted' : ''}{l.created_by === 'auto' ? ' · automatic' : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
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
            {inv && inv.settings.mode !== 'off' && (
              <input type="checkbox" aria-label={`Select ${p.first_name}`} checked={sel.has(p.id)} disabled={!p.email || p.do_not_invite}
                onChange={(e) => setSel((cur) => { const n = new Set(cur); if (e.target.checked) n.add(p.id); else n.delete(p.id); return n })}
                style={{ width: 16, height: 16, marginRight: 10 }} />
            )}
            <div className="main">
              <div className="t">{p.first_name} {p.last_name}{p.unit_number ? <span style={{ fontWeight: 400, color: MUTED }}> · Unit {p.unit_number}</span> : null}</div>
              <div className="m">
                {TYPE_LABEL[p.person_type] ?? p.person_type} · {p.email || 'no email'}{p.phone ? ` · ${p.phone}` : ''}
                {p.needs_attention ? <span style={{ color: '#B25000', fontWeight: 600 }}> · {ATTN[p.needs_attention] ?? p.needs_attention}</span> : null}
              </div>
            </div>
            <span style={{ fontSize: 12, color: p.app_access === 'off' ? '#B3261E' : p.invite_status === 'set_up' || p.app_access === 'on' ? '#1A7F37' : MUTED, whiteSpace: 'nowrap' }}>{p.app_access === 'off' ? 'Access removed' : p.do_not_invite ? 'Don’t invite' : p.invite_status === 'set_up' || p.app_access === 'on' ? 'Has the app' : p.invite_status === 'sent' ? 'Invited' : 'Not invited'}</span>
            {p.app_access && <button type="button" className="sy-b line sm" style={{ marginLeft: 8, ...(p.app_access === 'on' ? { color: '#B3261E' } : {}) }} disabled={busy} onClick={() => void setAccess(p, p.app_access === 'off')}>{p.app_access === 'off' ? 'Turn back on' : 'Remove access'}</button>}
            {inv && inv.settings.mode !== 'off' && p.invite_status !== 'set_up' && (
              <div style={{ display: 'flex', gap: 6, marginLeft: 8 }}>
                {p.phone && p.email && !p.do_not_invite && <button type="button" className="sy-b line sm" disabled={busy} onClick={() => void rowAction('text', p)}>Text link</button>}
                {p.invite_status === 'sent' && <button type="button" className="sy-b line sm" disabled={busy} onClick={() => void rowAction('cancel', p)}>Cancel</button>}
                <button type="button" className="sy-b line sm" disabled={busy} onClick={() => void rowAction('do_not_invite', p)}>{p.do_not_invite ? 'Allow' : 'Don’t invite'}</button>
              </div>
            )}
          </div>
        ))}
      {shown.length === 300 && <div style={{ fontSize: 12.5, color: MUTED, marginTop: 6 }}>Showing the first 300 — search to narrow.</div>}
      {preview && (
        <Sheet title={preview.count ? `Email ${preview.count} ${preview.count === 1 ? 'person' : 'people'}?` : 'Nobody to invite'} sub="Check the list. Nothing is sent until you press Send." onClose={() => setPreview(null)} locked={busy}>
          {preview.over_limit && <Note tone="orange">More people qualify — this sends to the first {preview.count}. Run it again for the rest.</Note>}
          <div style={{ maxHeight: 260, overflow: 'auto', fontSize: 13.5 }}>
            {(preview.will_send as Any[]).map((w) => <div key={w.id} style={{ padding: '5px 0', borderTop: '1px solid rgba(0,0,0,0.06)' }}>{w.name || '(no name)'} <span style={{ color: MUTED }}>· {w.email}{w.unit ? ` · Unit ${w.unit}` : ''} · {TYPE_LABEL[w.type] ?? w.type}</span></div>)}
          </div>
          {(preview.skipped as Any[]).length > 0 && (
            <div style={{ fontSize: 12.5, color: MUTED, marginTop: 10 }}>
              Skipped {(preview.skipped as Any[]).length}: {Object.entries((preview.skipped as Any[]).reduce((a: Record<string, number>, x) => ({ ...a, [x.reason]: (a[x.reason] ?? 0) + 1 }), {})).map(([r, n]) => `${n} ${SKIP[r] ?? r}`).join(', ')}.
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14 }}>
            <button type="button" className="sy-b line" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
            {preview.count > 0 && <button type="button" className="sy-b pri" disabled={busy} onClick={() => void confirmSend()}>{busy ? 'Sending…' : `Send ${preview.count} ${preview.count === 1 ? 'email' : 'emails'}`}</button>}
          </div>
        </Sheet>
      )}
    </Card>
  )
}
