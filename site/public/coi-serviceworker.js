if (typeof window === 'undefined') {
  self.addEventListener('install', () => self.skipWaiting())
  self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

  self.addEventListener('fetch', (event) => {
    const request = event.request

    if (!['document', 'worker', 'sharedworker'].includes(request.destination)) return
    if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return

    event.respondWith(
      fetch(request).then((response) => {
        if (response.status === 0) return response

        const headers = new Headers(response.headers)

        headers.set('Cross-Origin-Opener-Policy', 'same-origin')
        headers.set('Cross-Origin-Embedder-Policy', 'require-corp')

        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        })
      }),
    )
  })
} else if (window.crossOriginIsolated) {
  window.sessionStorage.removeItem('rook.coop.reload:' + window.location.pathname)
} else if (window.isSecureContext && 'serviceWorker' in navigator) {
  const script = document.currentScript
  const reloadKey = 'rook.coop.reload:' + window.location.pathname

  if (script instanceof HTMLScriptElement && !window.sessionStorage.getItem(reloadKey)) {
    const scriptUrl = script.src
    const scope = new URL('./', scriptUrl).pathname

    window.sessionStorage.setItem(reloadKey, 'true')

    navigator.serviceWorker
      .register(scriptUrl, { scope })
      .then(() => navigator.serviceWorker.ready)
      .then(() => window.location.reload())
      .catch((error) => {
        window.sessionStorage.removeItem(reloadKey)
        console.error('Could not enable shared memory through a service worker:', error)
      })
  }
} else {
  console.warn('Shared memory needs a secure context and service-worker support.')
}
