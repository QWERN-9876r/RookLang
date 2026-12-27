// Sections can change without a navigation. Resolve the worker from the current language root.
export function canEnableIsolation(): boolean {
  if (
    globalThis.crossOriginIsolated ||
    !globalThis.isSecureContext ||
    !('serviceWorker' in navigator)
  )
    return false

  return !sessionStorage.getItem('rook.coop.reload:' + location.pathname)
}

export function enableIsolation(root: string): boolean {
  if (!canEnableIsolation()) return false

  if (!document.getElementById('rook-coi-serviceworker')) {
    const script = document.createElement('script')

    script.id = 'rook-coi-serviceworker'
    script.src = root + 'coi-serviceworker.js'
    document.head.append(script)
  }

  return true
}

export function needsIsolation(source: string): boolean {
  return (
    /\bSharedArrayBuffer\b|,\s*shared\s*\)/.test(source) ||
    (/\bgo\s+/.test(source) && /\bstruct\b/.test(source))
  )
}
