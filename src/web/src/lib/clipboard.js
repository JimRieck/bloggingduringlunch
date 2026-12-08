// Copies text to the clipboard on every browser and device this site
// supports -- Windows, Mac, Linux, Android, iPhone/iPad -- including the
// in-app browsers (LinkedIn's, Facebook's) where the modern API is often
// missing or blocked. Call it straight from a click/tap handler: browsers
// only allow copying in response to the person's own action.
//
// Resolves true if the text was copied, false if the browser refused --
// then the caller should leave the text visible to copy by hand.
export async function copyText(text) {
  // The modern API needs a secure page (https, or localhost in
  // development); it's what Chrome, Edge, Firefox and Safari all use.
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Refused (permissions, an embedding page) -- try the older way.
    }
  }
  return copyWithSelection(text)
}

// The older way: put the text in an off-screen box, select it and ask the
// browser to copy. iPhone/iPad Safari ignores select() on a text box, so
// the text is selected with a range instead; the 16px font stops iOS
// zooming the page when the box is focused; readonly keeps the on-screen
// keyboard from opening.
function copyWithSelection(text) {
  const box = document.createElement('textarea')
  box.value = text
  box.setAttribute('readonly', '')
  box.setAttribute('aria-hidden', 'true')
  Object.assign(box.style, {
    position: 'fixed',
    top: '0',
    left: '-9999px',
    fontSize: '16px',
    opacity: '0',
  })
  document.body.appendChild(box)

  const selection = window.getSelection()
  const previous = selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  const range = document.createRange()
  range.selectNodeContents(box)
  selection.removeAllRanges()
  selection.addRange(range)
  box.setSelectionRange(0, text.length)

  let copied = false
  try {
    // Returns false, rather than throwing, when the browser refuses.
    copied = document.execCommand('copy')
  } catch {
    copied = false
  }

  selection.removeAllRanges()
  if (previous) selection.addRange(previous)
  box.remove()
  return copied
}
