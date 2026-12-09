// Runs before the first paint so a dark page never flashes light. The app keeps the choice in
// sync afterwards; this only reads it.
;(() => {
  let stored = null
  try {
    stored = localStorage.getItem('datum-theme')
  } catch {
    // Storage can be unavailable (private mode); the system preference decides then.
  }
  const dark =
    stored === 'dark' || (stored !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.classList.toggle('dark', dark)
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', dark ? '#101113' : '#f6f6f7')
})()
