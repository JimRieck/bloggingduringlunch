import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabaseClient.js'
import { StarRating } from './StarRating.jsx'
import { CommentSection } from './CommentSection.jsx'
import { PostArticle } from './PostArticle.jsx'
import { PostCard } from './PostCard.jsx'
import { Avatar } from './Avatar.jsx'
import { AUTHOR_PARAM } from '../lib/tenant.js'
import './RecentPosts.css'
import './TenantBlog.css'

// Two-step fetch, not an embed -- same reasoning as everywhere else in
// this file: `categories`/`tags` have their own RLS, and PostgREST
// embeds apply that RLS to the embedded side independently, which has
// bitten this project before (see Search.jsx's history). Fetching the
// join rows and the name lookups as two flat queries sidesteps that
// entirely rather than relying on exactly how an embed interacts with
// the (deliberately permissive-for-visible-posts) categories/tags
// policies.
async function loadCategoriesAndTags(postIds) {
  if (postIds.length === 0) return { categoriesByPost: new Map(), tagsByPost: new Map() }

  const [{ data: catLinks }, { data: tagLinks }] = await Promise.all([
    supabase.from('post_categories').select('post_id, category_id').in('post_id', postIds),
    supabase.from('post_tags').select('post_id, tag_id').in('post_id', postIds),
  ])

  const categoryIds = [...new Set((catLinks ?? []).map((r) => r.category_id))]
  const tagIds = [...new Set((tagLinks ?? []).map((r) => r.tag_id))]

  const [{ data: categoryRows }, { data: tagRows }] = await Promise.all([
    categoryIds.length
      ? supabase.from('categories').select('id, name').in('id', categoryIds)
      : Promise.resolve({ data: [] }),
    tagIds.length ? supabase.from('tags').select('id, name').in('id', tagIds) : Promise.resolve({ data: [] }),
  ])

  const categoryNameById = new Map((categoryRows ?? []).map((c) => [c.id, c.name]))
  const tagNameById = new Map((tagRows ?? []).map((t) => [t.id, t.name]))

  const categoriesByPost = new Map()
  for (const link of catLinks ?? []) {
    const name = categoryNameById.get(link.category_id)
    if (!name) continue
    categoriesByPost.set(link.post_id, [...(categoriesByPost.get(link.post_id) ?? []), name])
  }
  const tagsByPost = new Map()
  for (const link of tagLinks ?? []) {
    const name = tagNameById.get(link.tag_id)
    if (!name) continue
    tagsByPost.set(link.post_id, [...(tagsByPost.get(link.post_id) ?? []), name])
  }

  return { categoriesByPost, tagsByPost }
}

export function TenantBlog({ slug, postSlug }) {
  const [status, setStatus] = useState('loading')
  const [organization, setOrganization] = useState(null)
  const [posts, setPosts] = useState([])
  const [post, setPost] = useState(null)
  // ?author=<handle> narrows the blog to one author's posts -- the link an
  // author copies from My posts, e.g. to put on their company's website.
  const [authorHandle] = useState(() => new URLSearchParams(window.location.search).get(AUTHOR_PARAM))
  const [author, setAuthor] = useState(null)
  // Carried onto every link within the author's view, so reading a post
  // and coming back stays within that author's posts.
  const authorQuery = author ? `?${AUTHOR_PARAM}=${encodeURIComponent(author.author_handle)}` : ''

  useEffect(() => {
    let cancelled = false

    async function load() {
      const { data: org } = await supabase
        .from('organizations_public')
        .select('id, name, slug')
        .eq('slug', slug)
        .maybeSingle()

      if (cancelled) return
      if (!org) {
        setStatus('not-found')
        return
      }
      setOrganization(org)

      let authorRow = null
      if (authorHandle) {
        const { data } = await supabase
          .from('public_profiles')
          .select('id, display_name, avatar_url, author_handle')
          .eq('author_handle', authorHandle)
          .maybeSingle()
        if (cancelled) return
        // Unknown author: the list has nothing to show, but a single post
        // still shows -- just without the author's back link.
        if (!data && !postSlug) {
          setStatus('author-not-found')
          return
        }
        authorRow = data
        setAuthor(data)
      }

      if (postSlug) {
        const { data: onePost } = await supabase
          .from('posts')
          .select('id, title, description, slug, content, published_at, thumbnail_url, author_id')
          .eq('organization_id', org.id)
          .eq('slug', postSlug)
          .eq('status', 'published')
          .maybeSingle()

        if (cancelled) return
        if (!onePost) {
          setStatus('post-not-found')
          return
        }
        const { categoriesByPost, tagsByPost } = await loadCategoriesAndTags([onePost.id])
        if (cancelled) return
        setPost({
          ...onePost,
          categories: categoriesByPost.get(onePost.id) ?? [],
          tags: tagsByPost.get(onePost.id) ?? [],
        })
        setStatus('ready')
        // Don't count the author's own visits -- RLS also enforces this
        // (see 20260908203258_exclude_author_from_post_views.sql), this
        // just skips the doomed request. Deliberately re-checks the
        // live session here instead of reading the session store: it's
        // filled in asynchronously and starts out null on first paint,
        // so on a fresh page load (as opposed to client-side nav from
        // an already-logged-in state) it can still be stale by the
        // time this effect runs, which
        // let a real author's view request through and rely on RLS to
        // reject it rather than skipping it client-side as intended.
        const {
          data: { session: currentSession },
        } = await supabase.auth.getSession()
        if (cancelled) return
        if (currentSession?.user?.id !== onePost.author_id) {
          // supabase-js query builders are lazy thenables -- the request
          // never fires unless awaited/then'd, even for a fire-and-forget
          // insert like this one.
          // The link's utm_source tag (e.g. ?utm_source=linkedin) is kept
          // alongside the referrer: it still says where the reader came
          // from when their app hid the referrer.
          const utmSource = new URLSearchParams(window.location.search).get('utm_source')
          await supabase.from('post_views').insert({
            post_id: onePost.id,
            referrer: document.referrer || null,
            utm_source: utmSource ? utmSource.slice(0, 100) : null,
          })
        }
        return
      }

      // An author's page lists their posts as cards -- title, picture,
      // description, date and author -- so it needs neither the bodies nor
      // the categories and tags the full blog shows.
      if (authorRow) {
        const { data: authorPosts } = await supabase
          .from('posts')
          .select('id, title, description, slug, published_at, thumbnail_url')
          .eq('organization_id', org.id)
          .eq('status', 'published')
          .eq('author_id', authorRow.id)
          .order('published_at', { ascending: false })
        if (cancelled) return
        setPosts((authorPosts ?? []).map((p) => ({ ...p, organization: org, author: authorRow })))
        setStatus('ready')
        return
      }

      const { data: orgPosts } = await supabase
        .from('posts')
        .select('id, title, description, slug, content, published_at, thumbnail_url')
        .eq('organization_id', org.id)
        .eq('status', 'published')
        .order('published_at', { ascending: false })

      if (cancelled) return
      const rows = orgPosts ?? []
      const { categoriesByPost, tagsByPost } = await loadCategoriesAndTags(rows.map((p) => p.id))
      if (cancelled) return
      setPosts(
        rows.map((p) => ({
          ...p,
          categories: categoriesByPost.get(p.id) ?? [],
          tags: tagsByPost.get(p.id) ?? [],
        })),
      )
      setStatus('ready')
    }

    load()
    return () => {
      cancelled = true
    }
  }, [slug, postSlug, authorHandle])

  if (status === 'loading') {
    return (
      <div id="tenant-blog" className="tenant-status">
        <p>Loading…</p>
      </div>
    )
  }

  if (status === 'not-found') {
    return (
      <div id="tenant-blog" className="tenant-status">
        <a className="tenant-home-link" href="/">
          ← Blogging During Lunch
        </a>
        <h1>Blog not found</h1>
        <p>There&rsquo;s no blog at this address.</p>
      </div>
    )
  }

  if (status === 'author-not-found') {
    return (
      <div id="tenant-blog" className="tenant-status">
        <a className="tenant-home-link" href="/">
          ← Blogging During Lunch
        </a>
        <h1>Author not found</h1>
        <p>
          There&rsquo;s no author at this address. <a href={`/blog/${slug}`}>View {organization.name}&rsquo;s blog →</a>
        </p>
      </div>
    )
  }

  if (status === 'post-not-found') {
    return (
      <div id="tenant-blog" className="tenant-status">
        <a className="tenant-home-link" href="/">
          ← Blogging During Lunch
        </a>
        <h1>Post not found</h1>
        <p>
          There&rsquo;s no post at this address. <a href={`/blog/${slug}`}>View {organization.name}&rsquo;s blog →</a>
        </p>
      </div>
    )
  }

  if (postSlug && post) {
    return (
      <div id="tenant-blog">
        <header id="tenant-header">
          <a className="tenant-home-link" href="/">
            ← Blogging During Lunch
          </a>
          <h1>{organization.name}</h1>
        </header>
        <main id="tenant-posts">
          <PostArticle post={post}>
            <StarRating postId={post.id} />
            <CommentSection postId={post.id} />
          </PostArticle>
          {author ? (
            <a className="link" href={`/blog/${slug}${authorQuery}`}>
              ← More from {author.display_name || 'this author'}
            </a>
          ) : (
            <a className="link" href={`/blog/${slug}`}>
              ← All posts from {organization.name}
            </a>
          )}
        </main>
      </div>
    )
  }

  return (
    <div id="tenant-blog">
      <header id="tenant-header">
        <a className="tenant-home-link" href="/">
          ← Blogging During Lunch
        </a>
        <h1>{organization.name}</h1>
        {author && (
          <div className="tenant-author">
            <Avatar url={author.avatar_url} label={author.display_name} />
            <span>Posts by {author.display_name || 'this author'}</span>
            <a href={`/blog/${slug}`}>All posts on {organization.name} →</a>
          </div>
        )}
      </header>
      <main id="tenant-posts">
        {posts.length === 0 ? (
          <p className="tenant-empty">
            {author ? `No posts from ${author.display_name || 'this author'} yet.` : 'No posts published yet.'}
          </p>
        ) : author ? (
          <div className="post-grid author-post-grid">
            {posts.map((p) => (
              <PostCard key={p.id} post={p} href={`/blog/${slug}/${p.slug}${authorQuery}`} showBlog={false} />
            ))}
          </div>
        ) : (
          posts.map((p) => <PostArticle post={p} titleHref={`/blog/${slug}/${p.slug}`} id={p.slug} key={p.slug} />)
        )}
      </main>
    </div>
  )
}
