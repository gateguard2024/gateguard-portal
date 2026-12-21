// Public "delete your account" page — the URL Google Play and the App Store ask for. No login.
export const dynamic = 'force-static'
export const metadata = { title: 'Delete your GateGuard Access account' }

export default function DeleteAccountPage() {
  return (
    <main style={{ minHeight: '100vh', background: '#f7f8fb', color: '#1f2733', fontFamily: "'DM Sans', system-ui, sans-serif" }}>
      <div style={{ maxWidth: 680, margin: '0 auto', padding: '48px 22px 80px', lineHeight: 1.6, fontSize: 16 }}>
        <div style={{ fontSize: 13, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#5a6b82' }}>Gate Guard, LLC · GateGuard Access</div>
        <h1 style={{ fontSize: 30, fontWeight: 700, margin: '6px 0 20px' }}>Delete your account</h1>

        <h2 style={h2}>In the app (fastest)</h2>
        <ol style={ol}>
          <li>Open <b>GateGuard Access</b> and sign in.</li>
          <li>Tap <b>Account</b>.</li>
          <li>Tap <b>Delete my account</b>, then <b>Delete</b>.</li>
        </ol>

        <h2 style={h2}>By email</h2>
        <p style={{ margin: 0 }}>
          Can&rsquo;t open the app? Email <a href="mailto:support@gateguard.co?subject=Delete%20my%20GateGuard%20Access%20account" style={link}>support@gateguard.co</a> from
          the email you sign in with and ask us to delete your account. We do it within 7 days and reply to confirm.
        </p>

        <h2 style={h2}>What is deleted</h2>
        <p style={{ margin: 0 }}>
          Your app login (email, phone number, and name) is deleted right away, and you are signed out on every phone.
        </p>

        <h2 style={h2}>What is kept</h2>
        <p style={{ margin: 0 }}>
          The record of doors and gates you opened and guest passes you sent stays with your property for up to 1 year
          for safety and security, then is deleted. Your lease and your access through the leasing office are not
          changed — ask your property if you also want your access turned off.
        </p>

        <p style={{ marginTop: 28, color: '#6b7889', fontSize: 14 }}>
          See our full <a href="/privacy" style={link}>Privacy Policy</a>.
        </p>
      </div>
    </main>
  )
}

const h2: React.CSSProperties = { fontSize: 19, fontWeight: 700, margin: '24px 0 8px' }
const ol: React.CSSProperties = { margin: 0, paddingLeft: 22 }
const link: React.CSSProperties = { color: '#2f6bd0', textDecoration: 'none' }
