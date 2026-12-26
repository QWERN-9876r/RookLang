// Prerendered pages load in a hidden browser context before the reader opens them. Work that
// should belong to the reader — running an example, saving progress, loading the editor — waits
// until the page is shown; on an ordinary page it has already happened.

interface PrerenderDocument {
  prerendering?: boolean
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
}

function currentDocument(): PrerenderDocument {
  return (globalThis as unknown as { document: PrerenderDocument }).document
}

/** Whether this document is a prerender that the reader has not opened yet. */
export function isPrerendering(): boolean {
  return currentDocument().prerendering === true
}

/**
 * Runs `run` now on an active page, or as soon as a prerendered page becomes active. Returns the
 * function that stops waiting, for `defer`.
 */
export function whenActive(run: () => void): () => void {
  const doc = currentDocument()

  if (doc.prerendering !== true) {
    run()

    return () => {}
  }

  let stopped = false

  function stop() {
    stopped = true
    doc.removeEventListener('prerenderingchange', shown)
  }

  function shown() {
    if (stopped || doc.prerendering === true) return

    stop()
    run()
  }

  doc.addEventListener('prerenderingchange', shown)

  return stop
}
