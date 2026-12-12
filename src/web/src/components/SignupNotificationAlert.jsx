import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabaseClient.js'
import { formatSiteDateTime } from '../lib/siteTime.js'
import './SignupNotificationAlert.css'

// Top of /admin: new authors the site admins should have been emailed
// about but weren't (20261212100000_signup_notifications.sql). Shows who
// they are and why, so a broken email setup doesn't hide a signup.
// Nothing at all when every email went out, the normal case.
export function SignupNotificationAlert() {
  const [signups, setSignups] = useState([])
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    supabase.rpc('undelivered_signup_notifications').then(({ data }) => setSignups(data ?? []))
  }, [])

  async function retry() {
    setMessage('')
    setPending(true)
    const { error } = await supabase.rpc('retry_signup_notifications')
    setPending(false)
    setMessage(
      error
        ? 'Couldn’t start another try. Reload and try again.'
        : 'Trying again now. Reload in a couple of minutes: anyone still listed wasn’t sent.',
    )
  }

  if (signups.length === 0) return null

  return (
    <section className="signup-alert" aria-labelledby="signup-alert-title">
      <h2 id="signup-alert-title">
        {signups.length === 1
          ? '1 new author sign-up wasn’t emailed to you'
          : `${signups.length} new author sign-ups weren’t emailed to you`}
      </h2>
      <ul>
        {signups.map((s) => (
          <li key={s.user_id}>
            <strong>{s.username || s.email}</strong>
            {s.username && ` (${s.email})`}
            {s.organization_name && ` ${s.created_organization ? 'created' : 'joined'} ${s.organization_name}`}
            {s.confirmed_at && `, ${formatSiteDateTime(s.confirmed_at)}`}
            <span className="signup-alert-reason">{s.last_error || 'Still waiting to be sent.'}</span>
          </li>
        ))}
      </ul>
      <button type="button" className="admin-row-action" disabled={pending} onClick={retry}>
        Try sending again
      </button>
      {message && <p role="status">{message}</p>}
    </section>
  )
}
