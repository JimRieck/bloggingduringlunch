// Integration tests against a real local Supabase stack -- see
// signup.test.js for the pattern this follows.
//
// Covers 20261208100000_author_handles.sql: every author gets a handle
// for their author page (/blog/<blog>?author=<handle>) as they sign up --
// made from their name, unique, never changed afterwards -- and a reader
// can look it up and list just that author's posts in a blog.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminClient, cleanupTestData, confirmSignup, createTestClient } from '../helpers/testClients.js'

const runId = crypto.randomUUID().slice(0, 8)
const createdUserIds = []
const createdOrgIds = []

async function signUp(email, username, extra = {}) {
  const client = createTestClient()
  const { data, error } = await client.auth.signUp({
    email,
    password: 'password123',
    options: { data: { username, user_type: 'author', ...extra } },
  })
  if (error) throw error
  createdUserIds.push(data.user.id)
  await confirmSignup(client, email)
  return { client, id: data.user.id }
}

async function handleOf(userId) {
  const { data } = await adminClient.from('profiles').select('author_handle').eq('id', userId).single()
  return data.author_handle
}

describe('author handles', () => {
  let jane
  let org

  beforeAll(async () => {
    jane = await signUp(`jane.${runId}@example.com`, `Jane Q ${runId}`, { new_organization_name: `Handles Org ${runId}` })
    const { data } = await jane.client
      .from('memberships')
      .select('organizations(id, slug, invite_code)')
      .eq('user_id', jane.id)
      .single()
    org = data.organizations
    createdOrgIds.push(org.id)
  })

  afterAll(() => cleanupTestData(createdOrgIds, createdUserIds))

  it('is made from the author’s name when they sign up', async () => {
    expect(await handleOf(jane.id)).toBe(`jane-q-${runId}`)
  })

  it('gets a number when someone already has it', async () => {
    const first = await signUp(`dup1.${runId}@example.com`, `Dup ${runId}`)
    const second = await signUp(`dup2.${runId}@example.com`, `Dup ${runId}`)
    expect(await handleOf(first.id)).toBe(`dup-${runId}`)
    expect(await handleOf(second.id)).toBe(`dup-${runId}-1`)
  })

  it('never spells out an email domain when the name is an email address', async () => {
    const person = await signUp(`mail.${runId}@example.com`, `alex.${runId}@secret-corp.com`)
    const handle = await handleOf(person.id)
    expect(handle).toBe(`alex-${runId}`)
    expect(handle).not.toMatch(/secret|corp/)
  })

  it('stays the same when the author renames themselves, and they can’t change it directly', async () => {
    const before = await handleOf(jane.id)
    await jane.client.from('profiles').update({ display_name: 'Someone Else Entirely' }).eq('id', jane.id)
    await jane.client.from('profiles').update({ author_handle: 'hijacked' }).eq('id', jane.id)
    expect(await handleOf(jane.id)).toBe(before)
  })

  it('a reader can look an author up by handle, and list just their posts in that blog', async () => {
    const colleague = await signUp(`colleague.${runId}@example.com`, `Colleague ${runId}`, { invite_code: org.invite_code })
    const published = { status: 'published', published_at: new Date().toISOString(), content: '<p>Body</p>' }
    await jane.client.from('posts').insert({ ...published, organization_id: org.id, author_id: jane.id, title: `Jane writes ${runId}` })
    await colleague.client
      .from('posts')
      .insert({ ...published, organization_id: org.id, author_id: colleague.id, title: `Colleague writes ${runId}` })

    const reader = createTestClient()
    const { data: author } = await reader
      .from('public_profiles')
      .select('id, display_name, author_handle')
      .eq('author_handle', await handleOf(jane.id))
      .single()
    expect(author.id).toBe(jane.id)

    // The same query TenantBlog.jsx runs for /blog/<blog>?author=<handle>.
    const { data: posts } = await reader
      .from('posts')
      .select('title')
      .eq('organization_id', org.id)
      .eq('status', 'published')
      .eq('author_id', author.id)
    expect(posts.map((p) => p.title)).toEqual([`Jane writes ${runId}`])
  })

  it('a handle nobody has finds nobody', async () => {
    const { data } = await createTestClient()
      .from('public_profiles')
      .select('id')
      .eq('author_handle', `nobody-${runId}`)
      .maybeSingle()
    expect(data).toBeNull()
  })
})
