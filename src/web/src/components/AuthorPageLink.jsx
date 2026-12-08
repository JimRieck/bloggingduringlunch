import { useRef, useState } from 'react'
import { copyText } from '../lib/clipboard.js'
import { getAuthorPageUrl } from '../lib/tenant.js'
import { useAccountStore } from '../stores/index.js'
import './AuthorPageLink.css'

// On My posts: the address of the author's own page in this blog --
// /blog/<blog>?author=<handle>, showing only their posts -- to share or
// put on another website, with a button to copy it and one to open it.
// The address stays visible in a box, so it can still be copied by hand
// on the rare browser that refuses to copy.
export function AuthorPageLink({ organizationSlug, organizationName }) {
  const handle = useAccountStore((s) => s.profile?.author_handle)
  const [status, setStatus] = useState(null)
  const inputRef = useRef(null)
  const timer = useRef(null)

  if (!handle || !organizationSlug) return null
  const url = getAuthorPageUrl(organizationSlug, handle)

  async function handleCopy() {
    const copied = await copyText(url)
    setStatus(copied ? 'copied' : 'failed')
    if (!copied) inputRef.current?.select()
    clearTimeout(timer.current)
    if (copied) timer.current = setTimeout(() => setStatus(null), 2500)
  }

  return (
    <section className="author-page-link" aria-labelledby="author-page-link-title">
      <h3 id="author-page-link-title">Your author page</h3>
      <p className="author-page-link-intro">
        Just your posts on {organizationName} — to share, or to link from another website.
      </p>
      <div className="author-page-link-row">
        <input
          ref={inputRef}
          type="text"
          readOnly
          value={url}
          aria-label="Your author page address"
          onFocus={(e) => e.target.select()}
        />
        <button
          type="button"
          className="author-page-link-button"
          onClick={handleCopy}
          aria-label="Copy your author page address"
          title="Copy address"
        >
          <img src="/icons/copy-link.svg" alt="" />
          <span>{status === 'copied' ? 'Copied' : 'Copy'}</span>
        </button>
        <a
          className="author-page-link-button"
          href={url}
          target="_blank"
          rel="noopener"
          aria-label="Open your author page in a new tab"
          title="Open in a new tab"
        >
          <img src="/icons/external-link.svg" alt="" />
        </a>
      </div>
      <p className="author-page-link-status" role="status">
        {status === 'copied' && 'Copied to your clipboard.'}
        {status === 'failed' &&
          'Couldn’t copy automatically — the address is selected, so press Ctrl+C (⌘C on a Mac), or long-press it on a phone.'}
      </p>
    </section>
  )
}
