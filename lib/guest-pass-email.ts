/**
 * "Your gate pass" email — GateGuard guest / short-term link pass (lib/passes.ts).
 * Same look as the setup and key-ready emails (navy header, logo, steps, footer).
 * Layout follows what works in Brivo's pass email: who invited you + where, one big button,
 * what you can do, a fallback, help + company footer. Pure function; send with lib/email-sender.
 */
export interface GuestPassEmailInput {
  firstName: string
  hostName: string
  propertyName: string
  passUrl: string
  startsAt: Date
  endsAt: Date
  doors: string[]
  kind?: 'guest' | 'short_term'
  officePhone?: string | null
  logoUrl?: string
}

const BLUE = '#1665D8', NAVY = '#0A192F', INK = '#0F172A', INK2 = '#475569', BG = '#F2F4F8'
const FONT = '-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif'
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const when = (d: Date) => d.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' })

export function renderGuestPassEmail(i: GuestPassEmailInput): { subject: string; html: string; text: string } {
  const stay = i.kind === 'short_term'
  const property = esc(i.propertyName)
  const url = esc(i.passUrl)
  const logo = i.logoUrl ?? 'https://portal.gateguard.co/logo-sm.png'
  const subject = stay ? `Your stay pass for ${i.propertyName}` : `Your gate pass for ${i.propertyName}`
  const headline = `${stay ? 'Your stay pass' : 'Your gate pass'} is ready, ${esc(i.firstName)}.`
  const sub = stay ? `Your access to ${property} is set up for your stay.` : `${esc(i.hostName)} invited you to ${property}.`
  const doors = i.doors.length ? i.doors.map(esc).join(', ') : 'The guest entrance'

  const detail = (label: string, value: string) => `
    <tr><td style="padding:6px 0;font:400 13px/18px ${FONT};color:${INK2};width:90px;vertical-align:top;">${label}</td>
        <td style="padding:6px 0;font:600 14px/20px ${FONT};color:${INK};">${value}</td></tr>`
  const step = (n: number, title: string, body: string) => `
    <tr><td style="padding:0 0 16px 0;"><table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>
      <td width="36" valign="top"><div style="width:28px;height:28px;border-radius:14px;background:${BLUE};color:#fff;font:600 14px/28px ${FONT};text-align:center;">${n}</div></td>
      <td valign="top" style="font:600 15px/21px ${FONT};color:${INK};">${title}<div style="font:400 14px/20px ${FONT};color:${INK2};padding-top:2px;">${body}</div></td>
    </tr></table></td></tr>`
  const office = i.officePhone
    ? `Trouble at the gate? Call the ${property} office at <a href="tel:${esc(i.officePhone)}" style="color:${BLUE};text-decoration:none;">${esc(i.officePhone)}</a>${stay ? '' : `, or ask ${esc(i.hostName)}`}.`
    : `Trouble at the gate? ${stay ? `Contact the ${property} office.` : `Ask ${esc(i.hostName)} or the ${property} office.`}`

  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${BG};">
<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:${BG};"><tr><td align="center" style="padding:24px 12px;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="560" style="max-width:560px;width:100%;">
    <tr><td style="background:${NAVY};border-radius:14px 14px 0 0;padding:28px 32px 26px 32px;">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td><img src="${logo}" width="40" height="40" alt="GateGuard" style="display:block;border:0;"></td>
        <td style="padding-left:10px;font:600 13px/16px ${FONT};letter-spacing:2px;color:rgba(255,255,255,.75);">GATEGUARD</td>
      </tr></table>
      <div style="font:600 26px/32px ${FONT};color:#fff;padding-top:22px;">${headline}</div>
      <div style="font:400 15px/21px ${FONT};color:rgba(255,255,255,.75);padding-top:6px;">${sub}</div>
      <div style="padding-top:22px;"><a href="${url}" style="display:inline-block;background:${BLUE};color:#fff;text-decoration:none;border-radius:10px;padding:14px 28px;font:600 16px/20px ${FONT};">Open my pass</a></div>
      <div style="font:400 13px/18px ${FONT};color:rgba(255,255,255,.6);padding-top:12px;">No app to download. No password.</div>
    </td></tr>

    <tr><td style="background:#fff;padding:26px 32px 8px 32px;">
      <div style="font:600 12px/16px ${FONT};letter-spacing:1.2px;color:${INK2};padding-bottom:8px;">YOUR PASS</div>
      <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:${BG};border-radius:12px;padding:8px 16px;">
        ${detail('Where', property)}
        ${detail('From', esc(when(i.startsAt)))}
        ${detail('Until', esc(when(i.endsAt)))}
        ${detail('Opens', doors)}
      </table>
    </td></tr>

    <tr><td style="background:#fff;padding:22px 32px 4px 32px;">
      <div style="font:600 12px/16px ${FONT};letter-spacing:1.2px;color:${INK2};padding-bottom:14px;">AT THE GATE</div>
      <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
        ${step(1, 'Open this email on your phone', 'Tap <b>Open my pass</b>. Add the page to your home screen to find it faster next time.')}
        ${step(2, 'Tap the gate or door', 'Each one you can use has its own button. Tap it and the gate opens.')}
        ${step(3, 'Come back any time', `The same link works every visit until ${esc(when(i.endsAt))}.`)}
      </table>
    </td></tr>

    <tr><td style="background:#fff;border-radius:0 0 14px 14px;padding:4px 32px 28px 32px;">
      <div style="background:${BG};border-radius:10px;padding:14px 16px;font:400 13px/19px ${FONT};color:${INK2};">
        Button not working? Copy this link into your phone’s browser:<br>
        <a href="${url}" style="color:${BLUE};word-break:break-all;">${url}</a><br><br>
        This pass is just for you — please don’t forward it.<br><br>${office}
      </div>
    </td></tr>

    <tr><td align="center" style="padding:20px 12px;font:400 12px/18px ${FONT};color:#94A3B8;">
      <a href="https://gateguard.co/support" style="color:#94A3B8;">Help</a> &nbsp;·&nbsp; <a href="https://gateguard.co/privacy" style="color:#94A3B8;">Privacy</a><br>
      Gate Guard, LLC · 980 Hammond Drive, Suite 200, Atlanta, GA 30328<br>
      You’re receiving this because ${stay ? `${property} set up a stay for you` : `${esc(i.hostName)} sent you a pass to ${property}`}.
    </td></tr>
  </table>
</td></tr></table>
</body></html>`

  const text = [
    `${stay ? 'Your stay pass' : 'Your gate pass'} is ready, ${i.firstName}.`,
    stay ? `Your access to ${i.propertyName} is set up for your stay.` : `${i.hostName} invited you to ${i.propertyName}.`,
    '', `Open my pass: ${i.passUrl}`, '',
    `Where: ${i.propertyName}`, `From: ${when(i.startsAt)}`, `Until: ${when(i.endsAt)}`, `Opens: ${i.doors.join(', ') || 'The guest entrance'}`, '',
    'At the gate: open this email on your phone, tap Open my pass, then tap the gate. No app needed.',
    `The same link works every visit until ${when(i.endsAt)}. Please don't forward it.`,
    i.officePhone ? `Trouble? Call the office: ${i.officePhone}` : '',
  ].join('\n')
  return { subject, html, text }
}
