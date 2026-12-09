import { Avatar } from './Avatar.jsx'
import { formatSiteLongDate as formatDate } from '../lib/siteTime.js'

// The post-card look used everywhere a list of posts is browsed (the
// main page's recent-posts grid, and search results) -- factored out
// once it was needed identically in both places. Shows the post's
// description when it has one; these lists don't load post bodies, so
// there's no excerpt to fall back to.
// `showBlog={false}` leaves the blog's name off, for a page that's
// already all one blog (an author's page in TenantBlog.jsx).
export function PostCard({ post, href, newTab = false, note, showBlog = true }) {
  return (
    <article className="post-summary">
      {post.thumbnail_url && (
        <div className="post-thumbnail-frame">
          <img src={post.thumbnail_url} alt="" className="post-thumbnail" />
        </div>
      )}
      <div className="recent-post-byline">
        <Avatar url={post.author?.avatar_url} label={post.author?.display_name} />
        <span>By {post.author?.display_name || 'Unknown author'}</span>
      </div>
      <h2>
        {/* noopener without noreferrer: these are this site's own posts,
            and keeping the referrer is what lets the visit count as
            "This site" in traffic sources rather than "Direct". */}
        <a href={href} {...(newTab ? { target: '_blank', rel: 'noopener' } : {})}>
          {post.title}
        </a>
      </h2>
      {post.description && <p className="post-card-description">{post.description}</p>}
      <div className="recent-post-meta">
        {showBlog && <span>{post.organization.name}</span>}
        <time dateTime={post.published_at}>{formatDate(post.published_at)}</time>
      </div>
      {note && <div className="post-card-note">{note}</div>}
    </article>
  )
}
