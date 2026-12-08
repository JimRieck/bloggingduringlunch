// @vitest-environment jsdom
//
// lib/clipboard.js on the kinds of browser it has to cope with, simulated:
// the modern clipboard API working, refusing, or missing (an insecure
// page, an in-app browser), and the older copy command working or refusing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyText } from '../../src/lib/clipboard.js'

let execCommand

beforeEach(() => {
  execCommand = vi.fn(() => true)
  document.execCommand = execCommand
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete navigator.clipboard
})

function withClipboard(writeText) {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
}

describe('copyText', () => {
  it('uses the modern clipboard API where it works', async () => {
    const writeText = vi.fn(async () => {})
    withClipboard(writeText)
    expect(await copyText('https://example.com/a')).toBe(true)
    expect(writeText).toHaveBeenCalledWith('https://example.com/a')
    expect(execCommand).not.toHaveBeenCalled()
  })

  it('falls back to the copy command when the modern API refuses', async () => {
    withClipboard(vi.fn(async () => Promise.reject(new Error('NotAllowedError'))))
    expect(await copyText('https://example.com/b')).toBe(true)
    expect(execCommand).toHaveBeenCalledWith('copy')
  })

  it('skips the modern API on a page that isn’t secure (it would refuse anyway)', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true })
    const writeText = vi.fn(async () => {})
    withClipboard(writeText)
    expect(await copyText('x')).toBe(true)
    expect(writeText).not.toHaveBeenCalled()
    expect(execCommand).toHaveBeenCalledWith('copy')
  })

  it('works with no modern API at all (older and in-app browsers)', async () => {
    expect(await copyText('x')).toBe(true)
    expect(execCommand).toHaveBeenCalledWith('copy')
  })

  it('reports failure honestly when the browser refuses the copy command', async () => {
    execCommand.mockReturnValue(false)
    expect(await copyText('x')).toBe(false)
    execCommand.mockImplementation(() => {
      throw new Error('unsupported')
    })
    expect(await copyText('x')).toBe(false)
  })

  it('copies from a selected, read-only, 16px box and leaves nothing behind', async () => {
    let seen
    execCommand.mockImplementation(() => {
      const box = document.querySelector('textarea')
      seen = {
        value: box.value,
        readOnly: box.readOnly,
        fontSize: box.style.fontSize,
        selected: box.value.slice(box.selectionStart, box.selectionEnd),
      }
      return true
    })
    await copyText('https://example.com/c')
    expect(seen).toEqual({
      value: 'https://example.com/c',
      readOnly: true,
      fontSize: '16px',
      selected: 'https://example.com/c',
    })
    expect(document.querySelector('textarea')).toBeNull()
  })
})
