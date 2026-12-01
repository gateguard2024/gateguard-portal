import { renderGuestPassEmail } from './lib/guest-pass-email'
const m = renderGuestPassEmail({ firstName: 'Jordan', hostName: 'Russel Feldman', propertyName: 'East Ponce Village', passUrl: 'https://portal.gateguard.co/pass/3f9c…', startsAt: new Date('2026-12-05T14:00:00Z'), endsAt: new Date('2026-12-07T04:59:00Z'), doors: ['Phase 2 - Gate', 'Phase 3 - Gate'], officePhone: '(404) 555-0142' })
require('fs').writeFileSync('/tmp/guest-pass-sample.html', m.html)
