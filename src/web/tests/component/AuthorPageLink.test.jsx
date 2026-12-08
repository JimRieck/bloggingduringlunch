// @vitest-environment jsdom
//
// My posts' "Your author page" card. The account store and the clipboard
// are stand-ins here: the real store needs the app's Supabase settings,
// and lib/clipboard.js has its own tests.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

let profile
vi.mock('../../src/stores/index.js', () => ({
  useAccountStore: (selector) => selector({ profile }),
}))
const copyText = vi.fn()
vi.mock('../../src/lib/clipboard.js', () => ({ copyText: (...args) => copyText(...args) }))

const { AuthorPageLink } = await import('../../src/components/AuthorPageLink.jsx')

beforeEach(() => {
  profile = { author_handle: 'jim-rieck' }
  copyText.mockReset()
})

afterEach(cleanup)

const expectedUrl = `${window.location.origin}/blog/my-blog?author=jim-rieck`

describe('AuthorPageLink', () => {
  it('shows the author’s own page address, with copy and open buttons', () => {
    render(<AuthorPageLink organizationSlug="my-blog" organizationName="My Blog" />)
    expect(screen.getByRole('textbox', { name: 'Your author page address' })).toHaveValue(expectedUrl)
    expect(screen.getByRole('link', { name: 'Open your author page in a new tab' })).toHaveAttribute('href', expectedUrl)
    expect(screen.getByText(/Just your posts on My Blog/)).toBeInTheDocument()
  })

  it('copies the address and says so', async () => {
    copyText.mockResolvedValue(true)
    render(<AuthorPageLink organizationSlug="my-blog" organizationName="My Blog" />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy your author page address' }))
    })
    expect(copyText).toHaveBeenCalledWith(expectedUrl)
    expect(screen.getByRole('status')).toHaveTextContent('Copied to your clipboard.')
  })

  it('when the browser refuses, selects the address and explains how to copy it by hand', async () => {
    copyText.mockResolvedValue(false)
    render(<AuthorPageLink organizationSlug="my-blog" organizationName="My Blog" />)
    const box = screen.getByRole('textbox', { name: 'Your author page address' })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy your author page address' }))
    })
    expect(screen.getByRole('status')).toHaveTextContent(/Ctrl\+C/)
    expect(box.selectionStart).toBe(0)
    expect(box.selectionEnd).toBe(expectedUrl.length)
  })

  it('shows nothing until the profile (with its handle) has loaded', () => {
    profile = null
    const { container } = render(<AuthorPageLink organizationSlug="my-blog" organizationName="My Blog" />)
    expect(container).toBeEmptyDOMElement()
  })
})
