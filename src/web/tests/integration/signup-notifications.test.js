// Integration tests against a real local Supabase stack -- see
// signup.test.js for the pattern this follows.
//
// Covers emailing the site admins about new authors:
// 20261212100000_signup_notifications.sql (who gets queued, and when;
// retries; what a site admin sees) and the sending itself,
// supabase/functions/_shared/signupNotifications.ts -- the real code
// against the real database, with a fake `fetch` where Resend would be,
// so no email leaves the machine. The send-signup-notifications Edge
// Function around it is only checked for turning callers away.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { adminClient, cleanupTestData, confirmSignup, createTestClient } from '../helpers/testClients.js'
import { buildSignupEmail, processSignupNotifications } from '../../../../supabase/functions/_shared/signupNotifications.ts'

const runId = crypto.randomUUID().slice(0, 8)
const emailFor = (name) => `${name}.${runId}@example.com`
const PASSWORD = 'password123'

const createdUserIds = []
const createdOrgIds = []

async function signUp(name, metadata) {
  const client = createTestClient()
  const email = emailFor(name)
  const { data, error } = await client.auth.signUp({
    email,
    password: PASSWORD,
    options: { data: { username: `${name}-${runId}`, ...metadata } },
  })
  if (error) throw error
  createdUserIds.push(data.user.id)
  return { client, id: data.user.id, email, username: `${name}-${runId}` }
}

async function newUser(name, metadata) {
  const user = await signUp(name, metadata)
  await confirmSignup(user.client, user.email)
  return user
}

async function orgOf(userId) {
  const { data } = await adminClient
    .from('memberships')
    .select('organizations(id, name, slug, invite_code)')
    .eq('user_id', userId)
    .single()
  return data.organizations
}

async function newAuthorWithOrg(name, orgName) {
  const user = await newUser(name, { user_type: 'author', new_organization_name: orgName })
  const org = await orgOf(user.id)
  createdOrgIds.push(org.id)
  return { ...user, org }
}

async function queued(userId) {
  const { data, error } = await adminClient.from('signup_notifications').select('*').eq('user_id', userId)
  if (error) throw error
  return data
}

// Stands in for Resend: remembers every message, answers with `status`.
function fakeResend(status = 200) {
  const messages = []
  const keys = []
  const fetchImpl = async (_url, init) => {
    keys.push(init.headers['Idempotency-Key'])
    messages.push(...JSON.parse(init.body))
    return new Response(status === 200 ? '{"data":[]}' : 'daily quota reached', { status })
  }
  return { messages, keys, fetchImpl }
}

function run(resend, extra = {}) {
  return processSignupNotifications({
    admin: adminClient,
    apiKey: 'test-key',
    from: 'BDL <noreply@example.com>',
    appUrl: 'https://blog.test',
    batchSize: 200,
    fetchImpl: resend.fetchImpl,
    pause: async () => {},
    ...extra,
  })
}

const makeDue = (userId) =>
  adminClient.from('signup_notifications').update({ next_attempt_at: new Date().toISOString() }).eq('user_id', userId)

describe('signup notifications', () => {
  let siteAdmin

  beforeAll(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    siteAdmin = await newUser('notify-admin', { user_type: 'reader' })
    await adminClient.from('profiles').update({ is_site_admin: true }).eq('id', siteAdmin.id)
    // Anything another test file left waiting.
    await run(fakeResend())
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    await cleanupTestData(createdOrgIds, createdUserIds)
  })

  // Messages to this run's own admin that mention `user` (a local
  // database may have other site admins, who get their own copy).
  const toAdminAbout = (resend, user) =>
    resend.messages.filter((m) => m.to[0] === siteAdmin.email && m.text.includes(user.email))

  it('an author who creates an organization: one email with their details', async () => {
    const author = await newAuthorWithOrg('creator', `Notify Org ${runId}`)
    const resend = fakeResend()
    await run(resend)

    const messages = toAdminAbout(resend, author)
    expect(messages).toHaveLength(1)
    const [{ subject, text, html }] = messages
    expect(subject).toBe(`New author: ${author.username} (Notify Org ${runId})`)
    expect(text).toContain(`User ID: ${author.username}`)
    expect(text).toContain(`Email: ${author.email}`)
    expect(text).toContain(`Organization: Notify Org ${runId} (new, created)`)
    expect(text).toContain('Role: owner')
    expect(text).toContain(`Blog: https://blog.test/blog/${author.org.slug}`)
    expect(text).toMatch(/Signed up: \w{3} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M E[SD]T/)
    expect(text).toMatch(/Email confirmed: .+ E[SD]T/)
    expect(html).toContain(author.email)
    for (const body of [subject, text, html]) {
      expect(body).not.toContain(author.org.invite_code)
      expect(body).not.toContain(PASSWORD)
    }

    const [row] = await queued(author.id)
    expect(row).toMatchObject({ status: 'sent', attempts: 1, last_error: null, locked_at: null })
    expect(row.sent_at).not.toBeNull()
  })

  it('an author who joins by invite code: says joined, and leaves the code out', async () => {
    const owner = await newAuthorWithOrg('join-owner', `Joinable ${runId}`)
    const joiner = await newUser('joiner', { user_type: 'author', invite_code: owner.org.invite_code })
    const resend = fakeResend()
    await run(resend)

    const messages = toAdminAbout(resend, joiner)
    expect(messages).toHaveLength(1)
    expect(messages[0].text).toContain(`Organization: Joinable ${runId} (existing, joined)`)
    expect(messages[0].text).toContain('Role: editor')
    expect(JSON.stringify(messages[0])).not.toContain(owner.org.invite_code)
  })

  it('someone an org owner invited by email: notified once they accept', async () => {
    const owner = await newAuthorWithOrg('invite-owner', `Inviting ${runId}`)
    const email = emailFor('invitee')
    const { data: invite, error } = await adminClient.auth.admin.generateLink({
      type: 'invite',
      email,
      options: { data: { invite_code: owner.org.invite_code } },
    })
    expect(error).toBeNull()
    createdUserIds.push(invite.user.id)
    expect(await queued(invite.user.id)).toEqual([])

    await createTestClient().auth.verifyOtp({ token_hash: invite.properties.hashed_token, type: 'invite' })
    const resend = fakeResend()
    await run(resend)
    const messages = toAdminAbout(resend, { email })
    expect(messages).toHaveLength(1)
    expect(messages[0].text).toContain(`Organization: Inviting ${runId} (existing, joined)`)
    expect(messages[0].text).toContain('User ID: (not set yet)')
  })

  it('a reader: nothing is queued or sent', async () => {
    const reader = await newUser('reader', { user_type: 'reader' })
    expect(await queued(reader.id)).toEqual([])
    const resend = fakeResend()
    await run(resend)
    expect(toAdminAbout(resend, reader)).toEqual([])
  })

  it('waits until the email address is confirmed', async () => {
    const author = await signUp('unconfirmed', { user_type: 'author' })
    expect(await queued(author.id)).toEqual([])
    await confirmSignup(author.client, author.email, { mfa: false })
    expect(await queued(author.id)).toHaveLength(1)
  })

  it('never sends the same signup twice -- overlapping runs, later runs, or logging in again', async () => {
    const author = await newAuthorWithOrg('once', `Once ${runId}`)
    const resend = fakeResend()
    await Promise.all([run(resend), run(resend), run(resend)])
    await createTestClient().auth.signInWithPassword({ email: author.email, password: PASSWORD })
    await run(resend)
    expect(toAdminAbout(resend, author)).toHaveLength(1)
    expect(await queued(author.id)).toHaveLength(1)
  })

  it('when sending fails the signup still works, and it is retried later', async () => {
    const author = await newAuthorWithOrg('unlucky', `Unlucky ${runId}`)
    await run(fakeResend(500))

    const [failed] = await queued(author.id)
    expect(failed).toMatchObject({ status: 'pending', attempts: 1, locked_at: null })
    expect(failed.last_error).toBe('Resend answered 500: daily quota reached')
    expect(new Date(failed.next_attempt_at).getTime()).toBeGreaterThan(Date.now() + 4 * 60 * 1000)

    // The account is fully usable: logged in, with its organization.
    const { data: membership } = await author.client.from('memberships').select('role').eq('user_id', author.id).single()
    expect(membership.role).toBe('owner')

    // Not due yet, so the next run leaves it alone...
    const tooSoon = fakeResend()
    await run(tooSoon)
    expect(toAdminAbout(tooSoon, author)).toEqual([])

    // ...and once due it goes out, under the same key, so Resend can
    // drop a repeat.
    await makeDue(author.id)
    const resend = fakeResend()
    await run(resend)
    expect(toAdminAbout(resend, author)).toHaveLength(1)
    expect(resend.keys).toContain(`signup-notification/${author.id}`)
    expect((await queued(author.id))[0].status).toBe('sent')
  })

  it('records why nothing was sent when there is no Resend key', async () => {
    const author = await newAuthorWithOrg('no-key', `No Key ${runId}`)
    const resend = fakeResend()
    await run(resend, { apiKey: undefined })
    expect(resend.messages).toEqual([])
    expect((await queued(author.id))[0].last_error).toBe('RESEND_API_KEY is not set')
  })

  it('gives up after six attempts, shows site admins, and they can try again', async () => {
    const author = await newAuthorWithOrg('gives-up', `Gives Up ${runId}`)
    const undelivered = async (client) =>
      ((await client.rpc('undelivered_signup_notifications')).data ?? []).filter((r) => r.user_id === author.id)

    expect(await undelivered(siteAdmin.client)).toEqual([])
    for (let attempt = 0; attempt < 6; attempt++) {
      await makeDue(author.id)
      await run(fakeResend(500))
    }
    expect((await queued(author.id))[0]).toMatchObject({ status: 'failed', attempts: 6 })
    await makeDue(author.id)
    const ignored = fakeResend()
    await run(ignored)
    expect(toAdminAbout(ignored, author)).toEqual([])

    expect(await undelivered(siteAdmin.client)).toEqual([
      expect.objectContaining({
        username: author.username,
        email: author.email,
        organization_name: `Gives Up ${runId}`,
        created_organization: true,
        status: 'failed',
        last_error: 'Resend answered 500: daily quota reached',
      }),
    ])

    const { error } = await siteAdmin.client.rpc('retry_signup_notifications')
    expect(error).toBeNull()
    const resend = fakeResend()
    await run(resend)
    expect(toAdminAbout(resend, author)).toHaveLength(1)
    expect(await undelivered(siteAdmin.client)).toEqual([])
  })

  it('trying again while one is being sent neither doubles it up nor delays it', async () => {
    const author = await newAuthorWithOrg('midway', `Midway ${runId}`)
    const other = fakeResend()
    // "Try sending again" pressed, and another run started, mid-send.
    const fetchImpl = async () => {
      await siteAdmin.client.rpc('retry_signup_notifications')
      await run(other)
      return new Response('no', { status: 500 })
    }
    await run({ fetchImpl })
    expect(toAdminAbout(other, author)).toEqual([])
    const [row] = await queued(author.id)
    expect(row).toMatchObject({ status: 'pending', locked_at: null })
    expect(new Date(row.next_attempt_at).getTime()).toBeLessThan(Date.now() + 6 * 60 * 1000)
  })

  it('shows site admins one that has simply been waiting too long', async () => {
    const author = await newAuthorWithOrg('stuck', `Stuck ${runId}`)
    await adminClient
      .from('signup_notifications')
      .update({ created_at: new Date(Date.now() - 20 * 60 * 1000).toISOString() })
      .eq('user_id', author.id)
    const { data } = await siteAdmin.client.rpc('undelivered_signup_notifications')
    expect(data.find((r) => r.user_id === author.id)).toMatchObject({ status: 'pending', last_error: null })
  })

  it('only emails active site admins', async () => {
    const { data: before } = await adminClient.rpc('signup_notification_recipients')
    expect(before.map((r) => r.email)).toContain(siteAdmin.email)
    expect(before.map((r) => r.email)).not.toContain(emailFor('creator'))

    await adminClient.from('profiles').update({ disabled: true }).eq('id', siteAdmin.id)
    const { data: after } = await adminClient.rpc('signup_notification_recipients')
    await adminClient.from('profiles').update({ disabled: false }).eq('id', siteAdmin.id)
    expect(after.map((r) => r.email)).not.toContain(siteAdmin.email)
  })

  describe('everyone else', () => {
    let author
    beforeAll(async () => {
      author = await newAuthorWithOrg('outsider', `Outsider ${runId}`)
    })

    it('cannot see, queue or retry notifications, or call the sending functions', async () => {
      expect((await author.client.from('signup_notifications').select('user_id')).data).toEqual([])
      expect((await author.client.from('signup_notifications').insert({ user_id: author.id })).error).not.toBeNull()
      expect((await author.client.rpc('undelivered_signup_notifications')).data).toEqual([])
      expect((await author.client.rpc('retry_signup_notifications')).error).not.toBeNull()

      for (const client of [author.client, siteAdmin.client, createTestClient()]) {
        expect((await client.rpc('claim_signup_notifications')).error).not.toBeNull()
        expect((await client.rpc('signup_notification_recipients')).error).not.toBeNull()
        expect((await client.rpc('signup_details', { p_user_id: author.id })).error).not.toBeNull()
        expect(
          (await client.rpc('complete_signup_notification', { p_user_id: author.id, p_ok: true })).error,
        ).not.toBeNull()
      }
    })

    it('cannot set off emails through the Edge Function', async () => {
      const call = (headers) =>
        fetch(`${process.env.SUPABASE_URL}/functions/v1/send-signup-notifications`, { method: 'POST', headers, body: '{}' })
      const { data } = await siteAdmin.client.auth.getSession()

      expect((await call({})).status).toBe(401)
      expect((await call({ Authorization: 'Bearer not-the-secret' })).status).toBe(401)
      expect((await call({ Authorization: `Bearer ${process.env.SUPABASE_ANON_KEY}` })).status).toBe(401)
      expect((await call({ Authorization: `Bearer ${data.session.access_token}` })).status).toBe(401)
      expect((await queued(author.id))[0]).toMatchObject({ status: 'pending', attempts: 0 })
    })
  })
})

describe('the email', () => {
  const signup = {
    user_id: '1',
    username: 'jane',
    email: 'jane@example.com',
    role: 'owner',
    organization_name: 'Acme',
    organization_slug: 'acme',
    created_organization: true,
    signed_up_at: '2026-12-13T03:30:00Z',
    confirmed_at: '2026-07-01T16:00:00Z',
    invited_at: null,
  }
  const build = (overrides) => buildSignupEmail({ ...signup, ...overrides }, 'https://blog.test')

  it('gives dates in Eastern time, with daylight saving', () => {
    const text = build().text.replace(/ /g, ' ')
    expect(text).toContain('Signed up: Dec 12, 2026, 10:30 PM EST')
    expect(text).toContain('Email confirmed: Jul 1, 2026, 12:00 PM EDT')
  })

  it('escapes what people typed, and keeps the subject to one line', () => {
    const { html, subject } = build({
      username: '<img src=x onerror=alert(1)>\r\nBcc: everyone@example.com',
      organization_name: '"Tom & Jerry" <script>',
    })
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<script')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('&quot;Tom &amp; Jerry&quot; &lt;script&gt;')
    expect(subject).not.toMatch(/[\r\n]/)
  })

  it('handles someone invited by email, and an author with no organization', () => {
    const invited = build({ username: null, created_organization: false, role: 'editor', invited_at: signup.signed_up_at })
    expect(invited.subject).toBe('New author: jane@example.com (Acme)')
    expect(invited.text).toContain('User ID: (not set yet)')
    expect(invited.text).toContain('Invited by email: Dec 12')

    const alone = build({ organization_name: null, organization_slug: null, role: null })
    expect(alone.text).toContain('Organization: None')
    expect(alone.text).not.toContain('Role:')
  })
})
