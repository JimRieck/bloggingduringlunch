import { sendBatchEmails } from './batchEmail.ts'

// Emails the site admins about each new author waiting in
// signup_notifications (20261212100000_signup_notifications.sql). Free of
// Deno-only APIs, so the web app's Vitest suite runs it against the real
// local database with a fake `fetch` in place of Resend.

export type Signup = {
  user_id: string
  username: string | null
  email: string
  role: string | null
  organization_name: string | null
  organization_slug: string | null
  created_organization: boolean
  signed_up_at: string
  confirmed_at: string | null
  invited_at: string | null
}

// The one Supabase client method this needs.
type RpcClient = {
  // deno-lint-ignore no-explicit-any
  rpc(name: string, args?: Record<string, unknown>): PromiseLike<{ data: any; error: { message: string } | null }>
}

type Options = {
  admin: RpcClient
  apiKey?: string
  apiBase?: string
  from: string
  // The site's address, for links back to it.
  appUrl: string
  batchSize?: number
  fetchImpl?: typeof fetch
  pause?: (ms: number) => Promise<void>
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

// People type these, so keep them to one line of a sensible length.
function oneLine(text: string, max = 200) {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

// The site runs on Eastern time -- same format as formatSiteDateTime in
// src/web/src/lib/siteTime.js, which this can't import.
function easternDateTime(iso: string) {
  return new Date(iso).toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/New_York',
    timeZoneName: 'short',
  })
}

export function buildSignupEmail(signup: Signup, appUrl: string) {
  // Someone invited by email has no user ID until they set one.
  const name = oneLine(signup.username ?? '')
  const organization = oneLine(signup.organization_name ?? '')

  const how = !organization
    ? 'without an organization'
    : signup.created_organization
      ? `and created ${organization}`
      : `and joined ${organization}`

  const rows: [string, string][] = [
    ['User ID', name || '(not set yet)'],
    ['Email', oneLine(signup.email)],
    ['Organization', organization ? `${organization} (${signup.created_organization ? 'new, created' : 'existing, joined'})` : 'None'],
  ]
  if (signup.role) rows.push(['Role', signup.role])
  if (signup.organization_slug) rows.push(['Blog', `${appUrl}/blog/${signup.organization_slug}`])
  rows.push([signup.invited_at ? 'Invited by email' : 'Signed up', easternDateTime(signup.invited_at ?? signup.signed_up_at)])
  if (signup.confirmed_at) rows.push(['Email confirmed', easternDateTime(signup.confirmed_at)])

  const intro = `${name || oneLine(signup.email)} signed up as an author ${how}.`
  const manage = `${appUrl}/admin`

  const cell = 'padding:6px 16px 6px 0;vertical-align:top;text-align:left'
  const html =
    `<p>${escapeHtml(intro)}</p><table style="border-collapse:collapse">` +
    rows
      .map(
        ([label, value]) =>
          `<tr><th style="${cell};font-weight:600">${escapeHtml(label)}</th><td style="${cell};word-break:break-word">${escapeHtml(value)}</td></tr>`,
      )
      .join('') +
    '</table>' +
    `<p><a href="${escapeHtml(manage)}">Open Site admin</a></p>` +
    '<p>&mdash; Blogging During Lunch</p>'

  const text =
    `${intro}\n\n${rows.map(([label, value]) => `${label}: ${value}`).join('\n')}\n` +
    `\nSite admin: ${manage}\n` +
    '\n-- Blogging During Lunch\n'

  return {
    subject: oneLine(`New author: ${name || signup.email}${organization ? ` (${organization})` : ''}`, 150),
    html,
    text,
  }
}

// Sends every due notification (up to batchSize): one email about each
// new author, to each active site admin. A failure is recorded on the
// row, which the database then retries later.
export async function processSignupNotifications({
  admin,
  apiKey,
  apiBase,
  from,
  appUrl,
  batchSize = 10,
  fetchImpl = fetch,
  pause = wait,
}: Options): Promise<{ processed: number; sent: number; failed: number }> {
  const { data: recipientRows, error: recipientError } = await admin.rpc('signup_notification_recipients')
  if (recipientError) throw new Error(`recipients failed: ${recipientError.message}`)
  const recipients = ((recipientRows ?? []) as { email: string }[]).map((r) => r.email)

  const { data: claimed, error: claimError } = await admin.rpc('claim_signup_notifications', { max_rows: batchSize })
  if (claimError) throw new Error(`claim failed: ${claimError.message}`)
  const signups = (claimed ?? []) as Signup[]

  let sent = 0
  let failed = 0
  for (const [index, signup] of signups.entries()) {
    let problem = ''
    if (!apiKey) {
      problem = 'RESEND_API_KEY is not set'
    } else if (recipients.length === 0) {
      problem = 'There is no active site admin to email'
    } else {
      // Resend allows a handful of requests per second.
      if (index > 0) await pause(600)
      const result = await sendBatchEmails({
        ...buildSignupEmail(signup, appUrl),
        apiKey,
        apiBase,
        from,
        recipients,
        // If a run dies after sending but before recording it, the retry
        // doesn't email anyone twice.
        idempotencyKey: `signup-notification/${signup.user_id}`,
        onError: (message) => (problem = message),
        fetchImpl,
        pause,
      })
      if (result.failed > 0 && !problem) problem = 'The email could not be sent'
    }

    if (problem) {
      failed += 1
      console.error(`send-signup-notifications: ${signup.user_id} not sent:`, problem)
    } else {
      sent += 1
    }
    const { error: completeError } = await admin.rpc('complete_signup_notification', {
      p_user_id: signup.user_id,
      p_ok: !problem,
      p_error: problem || null,
    })
    if (completeError) {
      console.error(`send-signup-notifications: ${signup.user_id} result not recorded:`, completeError.message)
    }
  }

  return { processed: signups.length, sent, failed }
}
