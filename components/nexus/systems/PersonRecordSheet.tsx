'use client'
/**
 * One person's access record — opened from People → Record (staff portal and property portal).
 * Same facts as Brivo's user page (status, groups, credentials with dates, activity) plus GateGuard
 * Access keys, app and pass opens, guest passes sent, and the permanent access-change log.
 * "Print / Save as PDF" makes a clean, dated report for a dispute or court.
 */
import { useCallback, useEffect, useState } from 'react'
import { type Any, MUTED, Note, Sheet, getJson } from './shared'

const RANGES = [
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 180, label: '6 months' },
  { days: 365, label: '1 year' },
  { days: 760, label: '2 years' },
]
const SOURCE: Record<string, string> = { nexus: 'GateGuard staff', property_portal: 'Property portal', app: 'GateGuard Access app', brivo_sync: 'Seen in Brivo', system: 'Automatic' }
const CHANGE: Record<string, string> = {
  app_access_removed: 'App access removed', app_access_restored: 'App access turned back on', app_access_granted: 'App access given',
  person_added: 'Added', person_updated: 'Details updated', pass_issued: 'Pass issued', pass_cancelled: 'Pass cancelled',
  guest_pass_sent: 'Sent a guest pass', brivo_added: 'Added in Brivo', brivo_removed: 'Removed from Brivo',
  brivo_suspended: 'Suspended in Brivo', brivo_reactivated: 'Active again in Brivo', brivo_groups_changed: 'Brivo groups changed',
}
const SRC_LABEL: Record<string, string> = { brivo: 'Brivo', app: 'App', pass: 'Guest pass' }

/** Full date and time with the time zone, e.g. "Dec 11, 2026, 4:12:09 PM EST". */
export const when = (t?: string | null) =>
  t ? new Date(t).toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' }) : '—'
const day = (t?: string | null) => (t ? new Date(t.length === 10 ? `${t}T12:00:00` : t).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : '—')

export function PersonRecordSheet({ api, personId, name, onClose }: { api: string; personId: string; name: string; onClose: () => void }) {
  const [days, setDays] = useState(90)
  const [rec, setRec] = useState<Any | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [play, setPlay] = useState<{ camera_id: string; camera: string; ts: string; door: string | null } | null>(null)
  const [show, setShow] = useState(50)

  const load = useCallback(async (d: number) => {
    setRec(null); setErr(null); setShow(50)
    const r = await getJson(`${api}/people?view=record&person_id=${encodeURIComponent(personId)}&days=${d}`)
    if (r.ok) setRec(r.data.record); else setErr(r.data.error ?? 'Couldn’t load the record.')
  }, [api, personId])
  useEffect(() => { void load(days) }, [load, days])

  const r = rec
  return (
    <Sheet title={`Access record — ${name}`} sub="Everything about this person’s access at this property, with dates and times. Print it for a dispute or court." onClose={onClose} width={880}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <span style={{ fontSize: 13, color: MUTED }}>Activity for the last</span>
        <select className="sy-in" style={{ width: 130 }} value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {RANGES.map((x) => <option key={x.days} value={x.days}>{x.label}</option>)}
        </select>
        <span style={{ flex: 1 }} />
        <button type="button" className="sy-b" disabled={!r} onClick={() => r && printRecord(r)}>Print / Save as PDF</button>
      </div>

      {err && <Note tone="red">{err}</Note>}
      {!r && !err && <div className="sy-empty">Pulling the record from Brivo and Nexus…</div>}

      {r && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, fontSize: 13.5 }}>
          <Note tone={r.status.app_access_now || r.status.brivo_active ? 'green' : 'orange'}>
            <b>Right now:</b> {r.status.summary}
          </Note>

          <Section title="Profile">
            <Grid rows={[
              ['Name', r.person.name], ['Email', r.person.email ?? '—'], ['Phone', r.person.phone ?? '—'], ['Unit', r.person.unit ?? '—'],
              ['User type', r.person.type], ['At the property', r.person.active ? 'Yes' : 'No (moved out or removed)'],
              ['Lease / access dates', `${day(r.person.starts_on)} – ${r.person.ends_on ? day(r.person.ends_on) : 'no end date'}`],
              ['In Nexus since', day(r.person.first_seen_at)],
            ]} />
          </Section>

          <Section title="Brivo" sub={r.brivo.ok ? 'Live from Brivo just now.' : undefined}>
            {!r.brivo.ok ? <div style={{ color: MUTED }}>{r.brivo.error}</div> : (
              <>
                <Grid rows={[
                  ['Status', r.brivo.suspended ? 'SUSPENDED' : 'Active (not suspended)'],
                  ['Created in Brivo', when(r.brivo.created)], ['Last changed in Brivo', when(r.brivo.updated)],
                  ['Groups', r.brivo.groups.length ? r.brivo.groups.join(' · ') : 'None'],
                ]} />
                <table className="pr-t">
                  <thead><tr><th>Credential</th><th>Status</th><th>Effective from</th><th>To</th></tr></thead>
                  <tbody>
                    {r.brivo.credentials.length === 0 && <tr><td colSpan={4} style={{ color: MUTED }}>No credentials.</td></tr>}
                    {r.brivo.credentials.map((c: Any, i: number) => (
                      <tr key={i}><td>{c.label}{c.reference ? <div style={{ color: MUTED }}>{c.reference}</div> : null}</td><td>{c.active ? 'Active' : 'Suspended / off'}</td><td>{when(c.from)}</td><td>{c.to ? when(c.to) : 'No end date'}</td></tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </Section>

          {r.app.length > 0 && (
            <Section title="GateGuard Access app">
              <table className="pr-t">
                <thead><tr><th>Key</th><th>Given</th><th>Last changed</th><th>Ends</th><th>Signed in</th></tr></thead>
                <tbody>{r.app.map((a: Any, i: number) => (
                  <tr key={i}><td>{a.active ? 'On' : 'Off'}</td><td>{when(a.created_at)}</td><td>{when(a.updated_at)}</td><td>{a.ends_at ? when(a.ends_at) : 'No end date'}</td><td>{a.signed_in_app ? 'Yes' : 'Not yet'}</td></tr>
                ))}</tbody>
              </table>
            </Section>
          )}

          <Section title="Access changes" sub="Every change to this person’s access — who made it, when, and from where. Kept permanently.">
            {r.changes.length === 0 ? <div style={{ color: MUTED }}>No changes on file in Nexus. (This log started Dec 21, 2026. Earlier changes made in Brivo are in Brivo’s own audit log.)</div> : (
              <table className="pr-t">
                <thead><tr><th>When</th><th>Change</th><th>Details</th><th>By / from</th></tr></thead>
                <tbody>{r.changes.map((c: Any, i: number) => (
                  <tr key={i}><td style={{ whiteSpace: 'nowrap' }}>{when(c.at)}</td><td>{CHANGE[c.change] ?? c.change}</td><td>{c.detail ?? ''}</td><td>{[c.by, SOURCE[c.source] ?? c.source].filter(Boolean).join(' · ')}</td></tr>
                ))}</tbody>
              </table>
            )}
          </Section>

          <Section title={`Door activity — ${r.totals.entries} entr${r.totals.entries === 1 ? 'y' : 'ies'}, ${r.totals.denied} refused`} sub={r.activity_note}>
            {r.activity.length === 0 ? <div style={{ color: MUTED }}>No door activity in this period.</div> : (
              <>
                <table className="pr-t">
                  <thead><tr><th>When</th><th>Door / gate</th><th>What happened</th><th>With</th><th>Video</th></tr></thead>
                  <tbody>{r.activity.slice(0, show).map((a: Any, i: number) => (
                    <tr key={i} style={a.ok === false ? { color: '#B3261E' } : undefined}>
                      <td style={{ whiteSpace: 'nowrap' }}>{when(a.at)}</td><td>{a.door ?? '—'}</td><td>{a.what}</td><td>{a.how ?? SRC_LABEL[a.source]}</td>
                      <td>{a.video ? <button type="button" className="sy-b line sm" onClick={() => setPlay({ ...a.video, door: a.door })}>Play</button> : <span style={{ color: MUTED }}>—</span>}</td>
                    </tr>
                  ))}</tbody>
                </table>
                {r.activity.length > show && <button type="button" className="sy-b line sm" style={{ marginTop: 8 }} onClick={() => setShow(show + 200)}>Show more ({r.activity.length - show} left)</button>}
              </>
            )}
          </Section>

          {r.passes_sent.length > 0 && (
            <Section title="Guest passes they sent">
              <table className="pr-t">
                <thead><tr><th>Sent</th><th>Guest</th><th>Good from</th><th>To</th><th>Status</th></tr></thead>
                <tbody>{r.passes_sent.map((g: Any, i: number) => (
                  <tr key={i}><td>{when(g.at)}</td><td>{g.guest}</td><td>{when(g.from)}</td><td>{when(g.to)}</td><td>{g.status}</td></tr>
                ))}</tbody>
              </table>
            </Section>
          )}

          <div style={{ fontSize: 12, color: MUTED }}>Generated {when(r.generated_at)}. Video plays only while the camera system still keeps that recording.</div>
        </div>
      )}

      {play && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.7)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={() => setPlay(null)}>
          <div style={{ background: '#000', borderRadius: 12, overflow: 'hidden', width: 'min(900px, 92vw)' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ color: '#fff', padding: '10px 14px', fontSize: 13, display: 'flex', justifyContent: 'space-between' }}>
              <span>{play.door ?? 'Door'} · {play.camera} · {when(play.ts)}</span>
              <button type="button" className="sy-b line sm" onClick={() => setPlay(null)}>Close</button>
            </div>
            <video controls autoPlay style={{ width: '100%', display: 'block', aspectRatio: '16 / 9' }}
              src={`${api}/camera-clip?camera_id=${encodeURIComponent(play.camera_id)}&ts=${encodeURIComponent(play.ts)}`} />
          </div>
        </div>
      )}

      <style>{`.pr-t{width:100%;border-collapse:collapse;margin-top:8px;font-size:12.5px}.pr-t th{text-align:left;color:${MUTED};font-weight:600;border-bottom:1px solid rgba(0,0,0,.12);padding:6px 8px}.pr-t td{border-bottom:1px solid rgba(0,0,0,.06);padding:6px 8px;vertical-align:top}`}</style>
    </Sheet>
  )
}

function Section({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={{ fontWeight: 700, fontSize: 14.5 }}>{title}</div>
      {sub && <div style={{ fontSize: 12.5, color: MUTED, marginTop: 2 }}>{sub}</div>}
      <div style={{ marginTop: 6 }}>{children}</div>
    </div>
  )
}

function Grid({ rows }: { rows: [string, string][] }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '180px 1fr', gap: '4px 12px' }}>
      {rows.map(([k, v]) => <div key={k} style={{ display: 'contents' }}><div style={{ color: MUTED }}>{k}</div><div>{v}</div></div>)}
    </div>
  )
}

// ── Printable report ─────────────────────────────────────────────────────────
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

function table(head: string[], rows: string[][], empty: string) {
  if (!rows.length) return `<p class="muted">${esc(empty)}</p>`
  return `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
}

export function printRecord(r: Any) {
  const w = window.open('', '_blank')
  if (!w) { alert('Allow pop-ups for this site to print the record.'); return }
  const p = r.person
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Access record — ${esc(p.name)} — ${esc(r.property.name)}</title>
<style>
body{font:12px/1.45 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111;margin:32px}
h1{font-size:20px;margin:0 0 2px}h2{font-size:14px;margin:22px 0 6px;border-bottom:2px solid #111;padding-bottom:3px}
.muted{color:#555}.kv{display:grid;grid-template-columns:190px 1fr;gap:3px 12px}.kv div:nth-child(odd){color:#555}
table{width:100%;border-collapse:collapse;margin-top:4px}th{text-align:left;border-bottom:1px solid #999;padding:4px 6px;font-size:11px}
td{border-bottom:1px solid #ddd;padding:4px 6px;vertical-align:top}.box{border:1px solid #111;padding:8px 10px;margin-top:10px}
@media print{body{margin:14mm}h2{break-after:avoid}tr{break-inside:avoid}}
</style></head><body>
<div class="muted">Gate Guard, LLC · GateGuard Nexus — access record</div>
<h1>${esc(p.name)}</h1>
<div>${esc(r.property.name)}${r.property.address ? ` · ${esc(r.property.address)}` : ''}${p.unit ? ` · Unit ${esc(p.unit)}` : ''}</div>
<div class="muted">Period: ${esc(when(r.range.from))} to ${esc(when(r.range.to))} · Generated ${esc(when(r.generated_at))}</div>
<div class="box"><b>Status when this report was generated:</b> ${esc(r.status.summary)}</div>

<h2>Profile</h2>
<div class="kv">
<div>Email</div><div>${esc(p.email ?? '—')}</div><div>Phone</div><div>${esc(p.phone ?? '—')}</div>
<div>User type</div><div>${esc(p.type)}</div><div>At the property</div><div>${p.active ? 'Yes' : 'No (moved out or removed)'}</div>
<div>Lease / access dates</div><div>${esc(day(p.starts_on))} – ${esc(p.ends_on ? day(p.ends_on) : 'no end date')}</div>
<div>Brivo user ID</div><div>${esc(p.brivo_user_id ?? '—')}</div>
</div>

<h2>Brivo (read live from Brivo when this report was generated)</h2>
${r.brivo.ok ? `<div class="kv">
<div>Status</div><div>${r.brivo.suspended ? 'SUSPENDED' : 'Active (not suspended)'}</div>
<div>Created in Brivo</div><div>${esc(when(r.brivo.created))}</div><div>Last changed in Brivo</div><div>${esc(when(r.brivo.updated))}</div>
<div>Groups</div><div>${esc(r.brivo.groups.join(' · ') || 'None')}</div></div>
${table(['Credential', 'Status', 'Effective from', 'To'], r.brivo.credentials.map((c: Any) => [`${c.label}${c.reference ? ` (${c.reference})` : ''}`, c.active ? 'Active' : 'Suspended / off', when(c.from), c.to ? when(c.to) : 'No end date']), 'No credentials.')}`
    : `<p class="muted">${esc(r.brivo.error)}</p>`}

${r.app.length ? `<h2>GateGuard Access app</h2>${table(['Key', 'Given', 'Last changed', 'Ends', 'Signed in'], r.app.map((a: Any) => [a.active ? 'On' : 'Off', when(a.created_at), when(a.updated_at), a.ends_at ? when(a.ends_at) : 'No end date', a.signed_in_app ? 'Yes' : 'Not yet']), '')}` : ''}

<h2>Access changes</h2>
${table(['When', 'Change', 'Details', 'By / from'], r.changes.map((c: Any) => [when(c.at), CHANGE[c.change] ?? c.change, c.detail ?? '', [c.by, SOURCE[c.source] ?? c.source].filter(Boolean).join(' · ')]), 'No changes on file in Nexus for this person. (Nexus began logging access changes on Dec 21, 2026; earlier changes made in Brivo are in Brivo’s audit log.)')}

<h2>Door activity — ${r.totals.entries} entries, ${r.totals.denied} refused</h2>
<p class="muted">${esc(r.activity_note)}</p>
${table(['When', 'Door / gate', 'What happened', 'With'], r.activity.map((a: Any) => [when(a.at), a.door ?? '—', a.what, a.how ?? SRC_LABEL[a.source]]), 'No door activity in this period.')}

${r.passes_sent.length ? `<h2>Guest passes they sent</h2>${table(['Sent', 'Guest', 'Good from', 'To', 'Status'], r.passes_sent.map((g: Any) => [when(g.at), g.guest, when(g.from), when(g.to), g.status]), '')}` : ''}

<p class="muted" style="margin-top:24px">Door events come from the property’s Brivo access control system and the GateGuard Access app, recorded as they happened. Times are shown in the time zone of the computer that generated this report.</p>
<script>window.onload=function(){setTimeout(function(){window.print()},300)}</script>
</body></html>`
  w.document.open(); w.document.write(html); w.document.close()
}
