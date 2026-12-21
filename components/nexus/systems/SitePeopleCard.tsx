'use client'
/**
 * Systems → People → "People in Nexus": this property's people copied from Brivo
 * (or a CSV) into Nexus — the list the resident app, invites and Access screens use.
 * Sync is read-only on Brivo and NEVER emails anyone. API: /api/sites/[id]/people.
 * Invites (Phase 3): property setting Off / Review first / Automatic; staff pick people,
 * see a preview + count, then confirm. Log = move_in_invites.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { type Any, Card, Field, MUTED, Note, Sheet, fmtWhen, getJson, send, type SiteCtx } from './shared'
import { PersonRecordSheet } from './PersonRecordSheet'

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
  const api = ctx.apiBase ?? `/api/sites/${siteId}`
  const [data, setData] = useState<{ people: Any[]; counts: Any; last_sync: string | null; health?: Any | null } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [filter, setFilter] = useState<'all' | 'resident' | 'staff' | 'vendor' | 'attention'>('all')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const [inv, setInv] = useState<{ settings: Any; log: Any[] } | null>(null)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [preview, setPreview] = useState<(Any & { ids?: string[]; resend?: boolean }) | null>(null)
  const [showLog, setShowLog] = useState(false)
  const blank = { type: 'resident', first_name: '', last_name: '', email: '', phone: '', unit: '', starts_on: '', ends_on: '', invite: true, photo: '', brivo: false, groups: [] as string[], pin: '', fob: '' }
  const [adding, setAdding] = useState<typeof blank | null>(null)
  const [record, setRecord] = useState<{ id: string; name: string } | null>(null)
  const [bGroups, setBGroups] = useState<{ id: string; name: string }[] | null>(null)
  const [gq, setGq] = useState('')
  const photoRef = useRef<HTMLInputElement>(null)
  const camRef = useRef<HTMLInputElement>(null)

  async function loadGroups() {
    if (bGroups) return
    const r = await getJson(`${api}/people?view=brivo_groups`)
    setBGroups(Array.isArray(r.data.groups) ? r.data.groups : [])
  }
  // Photo → 640 px JPEG in the browser (small upload, same as move-in).
  async function pickPhoto(file: File) {
    const url = URL.createObjectURL(file)
    const img = new Image()
    await new Promise((ok, bad) => { img.onload = ok; img.onerror = bad; img.src = url }).catch(() => null)
    const side = Math.min(img.width, img.height)
    if (!side) { notify('That picture couldn’t be read.', false); return }
    const c = document.createElement('canvas'); c.width = 640; c.height = 640
    c.getContext('2d')!.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 640, 640)
    URL.revokeObjectURL(url)
    setAdding((a) => (a ? { ...a, photo: c.toDataURL('image/jpeg', 0.85) } : a))
  }
  // Typing a unit ticks that unit's Brivo groups ("Unit 1247 – …").
  function setUnit(unit: string) {
    setAdding((a) => {
      if (!a) return a
      const unitGroups = (bGroups ?? []).filter((g) => unit.trim() && new RegExp(`\\bunit\\s*0*${unit.trim().replace(/^0+/, '').replace(/[^\w]/g, '')}\\b`, 'i').test(g.name)).map((g) => g.id)
      const others = a.groups.filter((id) => !/\bunit\s*\d/i.test((bGroups ?? []).find((g) => g.id === id)?.name ?? ''))
      return { ...a, unit, groups: a.brivo ? Array.from(new Set([...others, ...unitGroups])) : a.groups }
    })
  }

  async function addPerson() {
    if (!adding) return
    setBusy(true)
    const { invite, photo, brivo, groups, pin, fob, ...person } = adding
    const r = await send(`${api}/people`, 'POST', {
      action: 'add', person, invite: invite && !!person.email, photo: photo || null,
      brivo: brivo ? { groups, pin: pin || undefined, fob: fob || undefined } : undefined,
    })
    setBusy(false)
    const d = r.data as Any
    if (!r.ok) { notify(d.error ?? 'Couldn’t add them.', false); return }
    const extra = (d.notes as string[] | undefined)?.join(' ') ?? ''
    notify(`${person.first_name} ${d.updated ? 'updated' : 'added'}${d.invited ? ' and invited — the setup email is on its way.' : d.invite_error ? `. ${d.invite_error}` : '. No email sent.'}${extra ? ` ${extra}` : ''}`, !d.invite_error && !/Brivo:|not saved/.test(extra))
    setAdding(null)
    void load(); void loadInv()
  }

  const loadInv = useCallback(async () => {
    const r = await getJson(`${api}/people?view=invites`)
    if (r.ok) setInv(r.data as { settings: Any; log: Any[] })
  }, [api])
  useEffect(() => { void loadInv() }, [loadInv])

  async function saveSettings(patch: Any) {
    if (patch.mode === 'auto' && !window.confirm('Automatic: people who first show up AFTER now (from a Brivo sync or CSV) get an invite email automatically. Nobody already on the list is emailed. Turn on?')) return
    setBusy(true)
    const r = await send(`${api}/people`, 'POST', { action: 'settings', ...patch })
    setBusy(false)
    if (!r.ok) { notify(r.data.error ?? 'Couldn’t save.', false); return }
    notify('Invite setting saved. Nobody was emailed.')
    void loadInv()
  }
  async function askPreview(ids?: string[], resend = false) {
    setBusy(true)
    const r = await send(`${api}/people`, 'POST', { action: 'invite_preview', ids, resend })
    setBusy(false)
    if (!r.ok) { notify(r.data.error ?? 'Couldn’t check.', false); return }
    setPreview({ ...r.data, ids, resend })
  }
  async function confirmSend() {
    if (!preview) return
    setBusy(true)
    const r = await send(`${api}/people`, 'POST', { action: 'invite', ids: preview.ids, resend: preview.resend, confirm: preview.count })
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
    const r = await send(`${api}/people`, 'POST', { action: on ? 'restore_access' : 'remove_access', ids: [p.id] })
    setBusy(false)
    const d = r.data as Any
    if (!r.ok) { notify(d.error ?? 'Couldn’t change access.', false); return }
    notify(on ? `${p.first_name}’s app key is back on.` : `${p.first_name}’s access removed${d.passes ? ` and ${d.passes} guest pass${d.passes === 1 ? '' : 'es'} cancelled` : ''}.`)
    void load(); void loadInv()
  }

  async function rowAction(action: 'text' | 'cancel' | 'do_not_invite', p: Any) {
    if (action === 'text' && !window.confirm(`Text ${p.first_name} their setup link at ${p.phone}?`)) return
    setBusy(true)
    const r = await send(`${api}/people`, 'POST', action === 'text' ? { action, id: p.id } : { action, ids: [p.id], value: !p.do_not_invite })
    setBusy(false)
    if (!r.ok) { notify(r.data.error ?? 'Couldn’t do that.', false); return }
    notify(action === 'text' ? `Texted ${p.first_name}.` : action === 'cancel' ? `Cancelled ${p.first_name}’s invite — the link no longer works.` : p.do_not_invite ? `${p.first_name} can be invited again.` : `${p.first_name} won’t be invited.`)
    void load(); void loadInv()
  }

  const load = useCallback(async () => {
    const p = new URLSearchParams()
    if (filter === 'attention') p.set('attention', '1'); else if (filter !== 'all') p.set('type', filter)
    const r = await getJson(`${api}/people?${p}`)
    if (!r.ok) { setErr(r.data.error ?? 'Couldn’t load people.'); return }
    setErr(null); setData(r.data as typeof data & object)
  }, [api, filter])
  useEffect(() => { void load() }, [load])

  async function sync(confirm = false) {
    if (confirm && !window.confirm('Apply the held Brivo change? The people Brivo no longer lists will lose their app keys and guest passes. Only do this if those people really moved out.')) return
    setBusy(true)
    const r = await send(`${api}/people`, 'POST', { action: 'sync', confirm })
    setBusy(false)
    const d = r.data as Any
    if (!r.ok) { notify(d.error ?? 'Sync failed.', false); void load(); return }
    if (d.held) { notify(`Safety brake: ${d.heldDetail}. Nothing was removed — check the Brivo link before applying.`, false); void load(); return }
    notify(`Synced ${d.total} people from Brivo: ${d.added} new, ${d.removed} suspended (gone from Brivo 24 h+)${d.missing ? `, ${d.missing} missing for under 24 h (no change yet)` : ''}${d.needsAttention ? `, ${d.needsAttention} need attention` : ''}. ${d.auto_invited ? `Automatic invites sent to ${d.auto_invited} new people.` : 'Nobody was emailed.'}${d.groupsPending ? ' Units are still loading — sync again in a minute.' : ''}`)
    void load()
  }
  async function upload(file: File) {
    const rows = parseCsv(await file.text())
    if (!rows.length) { notify('That file has no rows.', false); return }
    if (!window.confirm(`Import ${rows.length} people from ${file.name}? Nobody will be emailed.`)) return
    setBusy(true)
    const r = await send(`${api}/people`, 'POST', { action: 'import', people: rows })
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
        <button type="button" className="sy-b pri sm" disabled={busy} onClick={() => { setAdding({ ...blank }); void loadGroups() }}>+ Add person</button>
        <button type="button" className="sy-b line sm" disabled={busy} onClick={() => fileRef.current?.click()}>Upload CSV</button>
        <button type="button" className="sy-b line sm" disabled={busy} onClick={() => void sync()}>{busy ? 'Working…' : 'Sync from Brivo'}</button>
      </div>}>
      <input ref={fileRef} type="file" accept=".csv,text/csv" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f) }} />
      <div style={{ fontSize: 12.5, color: MUTED, marginBottom: 10 }}>
        <LinkLight h={data?.health} lastSync={data?.last_sync ?? null} /> CSV columns: first_name, last_name, email, phone, unit, type, move_in, lease_end.
      </div>
      {data?.health?.state === 'held' && (
        <Note tone="orange">
          <b>Safety brake: Brivo’s list changed too much to trust.</b> {data.health.held_detail} Nobody was removed and everyone keeps their keys.
          Check the Brivo link (Setup &amp; keys) first. If these people really moved out, <button type="button" className="sy-b line sm" disabled={busy} onClick={() => void sync(true)}>Apply anyway</button>
        </Note>
      )}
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
            <button type="button" className="sy-b line sm" style={{ marginLeft: 8 }} onClick={() => setRecord({ id: p.id, name: `${p.first_name} ${p.last_name}`.trim() })}>Record</button>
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
      {record && <PersonRecordSheet api={api} personId={record.id} name={record.name} onClose={() => setRecord(null)} />}
      {adding && (
        <Sheet title="Add a person" sub="Profile, access and credentials in one place. Their GateGuard key turns on when they finish the setup email." onClose={() => setAdding(null)} locked={busy} width={640}>
          <div style={{ display: 'grid', gap: 18 }}>
            {/* Profile */}
            <section style={{ display: 'grid', gap: 10 }}>
              <div style={{ fontSize: 12, fontWeight: 600, letterSpacing: 1, color: MUTED }}>PROFILE</div>
              <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                <div style={{ width: 72, height: 72, borderRadius: 36, background: '#EEF1F5', overflow: 'hidden', display: 'grid', placeItems: 'center', flex: 'none', color: MUTED, fontSize: 12 }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {adding.photo ? <img src={adding.photo} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : 'Photo'}
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="sy-b line sm" onClick={() => photoRef.current?.click()}>Upload photo</button>
                  <button type="button" className="sy-b line sm" onClick={() => camRef.current?.click()}>Take photo</button>
                  {adding.photo && <button type="button" className="sy-b line sm" onClick={() => setAdding({ ...adding, photo: '' })}>Remove</button>}
                </div>
                <input ref={photoRef} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void pickPhoto(f) }} />
                <input ref={camRef} type="file" accept="image/*" capture="user" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void pickPhoto(f) }} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <Field label="First name *"><input className="sy-in" value={adding.first_name} onChange={(e) => setAdding({ ...adding, first_name: e.target.value })} /></Field>
                <Field label="Last name"><input className="sy-in" value={adding.last_name} onChange={(e) => setAdding({ ...adding, last_name: e.target.value })} /></Field>
                <Field label="Email (their app sign-in)"><input className="sy-in" type="email" value={adding.email} onChange={(e) => setAdding({ ...adding, email: e.target.value })} /></Field>
                <Field label="Mobile"><input className="sy-in" type="tel" value={adding.phone} onChange={(e) => setAdding({ ...adding, phone: e.target.value })} /></Field>
              </div>
            </section>

            {/* Access */}
            <section style={{ display: 'grid', gap: 10 }}>
              <div style={{ fontSize: 12, fontWeight: 600, letterSpacing: 1, color: MUTED }}>ACCESS</div>
              <div className="sy-chips">
                {(['resident', 'household', 'staff', 'vendor', 'short_term'] as const).map((t) => <button key={t} type="button" className="sy-chip" aria-pressed={adding.type === t} onClick={() => setAdding({ ...adding, type: t })}>{TYPE_LABEL[t]}</button>)}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
                <Field label={adding.type === 'resident' || adding.type === 'household' ? 'Unit *' : 'Unit'}><input className="sy-in" value={adding.unit} onChange={(e) => setUnit(e.target.value)} /></Field>
                <Field label={adding.type === 'resident' || adding.type === 'household' ? 'Move-in' : 'Starts'}><input className="sy-in" type="date" value={adding.starts_on} onChange={(e) => setAdding({ ...adding, starts_on: e.target.value })} /></Field>
                <Field label={adding.type === 'resident' || adding.type === 'household' ? 'Lease end' : 'Ends'}><input className="sy-in" type="date" value={adding.ends_on} min={adding.starts_on || undefined} onChange={(e) => setAdding({ ...adding, ends_on: e.target.value })} /></Field>
              </div>
              <div style={{ fontSize: 12.5, color: MUTED }}>In the app they get the doors ticked for {TYPE_LABEL[adding.type]} in “Who can open what”.</div>
            </section>

            {/* Credentials */}
            <section style={{ display: 'grid', gap: 10 }}>
              <div style={{ fontSize: 12, fontWeight: 600, letterSpacing: 1, color: MUTED }}>CREDENTIALS</div>
              <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 13.5, cursor: adding.email ? 'pointer' : 'default', opacity: adding.email ? 1 : 0.6 }}>
                <input type="checkbox" checked={adding.invite && !!adding.email} disabled={!adding.email} onChange={(e) => setAdding({ ...adding, invite: e.target.checked })} style={{ marginTop: 3 }} />
                <span><b style={{ fontWeight: 600 }}>GateGuard Access app</b> — send the setup email now{adding.email ? '' : ' (needs an email)'}<br /><span style={{ color: MUTED, fontSize: 12.5 }}>Their phone becomes their key when they finish setup.</span></span>
              </label>
              {inv?.settings.mode === 'off' && <Note tone="orange">App invites are Off for this property — they’ll be added without an email.</Note>}
              <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 13.5, cursor: 'pointer' }}>
                <input type="checkbox" checked={adding.brivo} onChange={(e) => { const on = e.target.checked; setAdding({ ...adding, brivo: on }); if (on) { void loadGroups(); setTimeout(() => setUnit(adding.unit), 0) } }} style={{ marginTop: 3 }} />
                <span><b style={{ fontWeight: 600 }}>Fob or PIN (Brivo)</b> — also create them in Brivo<br /><span style={{ color: MUTED, fontSize: 12.5 }}>For a key fob or keypad PIN. The groups decide which doors the fob/PIN opens.</span></span>
              </label>
              {adding.brivo && (
                <div style={{ display: 'grid', gap: 10, paddingLeft: 26 }}>
                  <div>
                    <div className="sy-lbl" style={{ marginBottom: 4 }}>Brivo groups ({adding.groups.length} picked)</div>
                    <input className="sy-in" placeholder="Search groups" value={gq} onChange={(e) => setGq(e.target.value)} style={{ marginBottom: 6 }} />
                    <div style={{ maxHeight: 170, overflow: 'auto', border: '1px solid rgba(0,0,0,0.1)', borderRadius: 10, padding: '4px 10px' }}>
                      {bGroups === null ? <div className="sy-empty">Loading groups…</div> : bGroups.length === 0 ? <div className="sy-empty">No Brivo groups found.</div> :
                        [...bGroups].sort((x, y) => Number(adding.groups.includes(y.id)) - Number(adding.groups.includes(x.id)))
                          .filter((g) => !gq.trim() || g.name.toLowerCase().includes(gq.trim().toLowerCase())).slice(0, 80).map((g) => (
                          <label key={g.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0', fontSize: 13, cursor: 'pointer' }}>
                            <input type="checkbox" checked={adding.groups.includes(g.id)} onChange={(e) => setAdding({ ...adding, groups: e.target.checked ? [...adding.groups, g.id] : adding.groups.filter((x) => x !== g.id) })} />
                            {g.name}
                          </label>
                        ))}
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <Field label="Gate PIN (4–8 digits)"><input className="sy-in" inputMode="numeric" autoComplete="off" value={adding.pin} onChange={(e) => setAdding({ ...adding, pin: e.target.value.replace(/\D/g, '').slice(0, 8) })} /></Field>
                    <Field label="Fob number"><input className="sy-in" value={adding.fob} onChange={(e) => setAdding({ ...adding, fob: e.target.value.trim() })} /></Field>
                  </div>
                </div>
              )}
            </section>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="sy-b line" disabled={busy} onClick={() => setAdding(null)}>Cancel</button>
              <button type="button" className="sy-b pri" disabled={busy || !adding.first_name.trim() || ((adding.type === 'resident' || adding.type === 'household') && !adding.unit.trim()) || (adding.brivo && !!adding.pin && adding.pin.length < 4)} onClick={() => void addPerson()}>
                {busy ? 'Saving…' : adding.invite && adding.email && inv?.settings.mode !== 'off' ? 'Add & send invite' : 'Add person'}
              </button>
            </div>
          </div>
        </Sheet>
      )}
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

/** People source health: green ok, amber stale, red broken, orange held by the safety brake. */
function LinkLight({ h, lastSync }: { h?: Any | null; lastSync: string | null }) {
  const when = h?.last_ok_at ?? lastSync
  const map: Record<string, [string, string]> = {
    ok: ['#30D158', 'Brivo link working'],
    stale: ['#FF9F0A', 'Brivo link: no update in a few hours'],
    broken: ['#FF453A', h?.last_error ? `Brivo link broken: ${h.last_error}` : 'Brivo link: no good sync in over a day'],
    held: ['#FF9F0A', 'Brivo change held by the safety brake'],
    never: ['#C7C7CC', 'Brivo link: not synced yet'],
  }
  const [color, label] = map[h?.state ?? ''] ?? ['#C7C7CC', 'Brivo link']
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginRight: 6 }}>
      <span aria-hidden style={{ width: 8, height: 8, borderRadius: 4, background: color, display: 'inline-block' }} />
      <span>{label}{when ? ` · last good sync ${fmtWhen(when)}` : ''}.</span>
    </span>
  )
}
