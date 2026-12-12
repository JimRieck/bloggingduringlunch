import { createClient } from 'jsr:@supabase/supabase-js@2'
import { json } from '../_shared/response.ts'
import { processSignupNotifications } from '../_shared/signupNotifications.ts'

// Emails the site admins about new authors. Called every minute by
// pg_cron, only when a notification is due (see the end of
// 20261212100000_signup_notifications.sql). verify_jwt is off in
// config.toml: like linkedin-process-due, the caller proves itself with
// the shared secret pg_cron reads from Vault, so nobody else -- logged in
// or not -- can set off emails. The request body is never read: what gets
// sent is decided entirely by the database.
Deno.serve(async (req) => {
  if (req.method !== 'POST') {
    return json({ error: 'method_not_allowed' }, 405)
  }

  const secret = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? ''
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const { data: valid } = await admin.rpc('check_social_cron_secret', { p_secret: secret })
  if (valid !== true) {
    return json({ error: 'unauthorized' }, 401)
  }

  try {
    return json(
      await processSignupNotifications({
        admin,
        apiKey: Deno.env.get('RESEND_API_KEY'),
        apiBase: Deno.env.get('RESEND_API_BASE') ?? undefined,
        from: Deno.env.get('RESEND_FROM_EMAIL') ?? 'Blogging During Lunch <onboarding@resend.dev>',
        appUrl: Deno.env.get('APP_URL') ?? 'https://bloggingduringlunch.com',
      }),
    )
  } catch (err) {
    console.error('send-signup-notifications:', err)
    return json({ error: 'send_failed' }, 500)
  }
})
