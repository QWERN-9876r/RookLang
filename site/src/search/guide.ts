import { $$owned } from 'rooklang/runtime'
import { guideText } from '../../section-search-data.ts'

type Index = Record<string, string>

const indexes = new Map<string, Promise<Index>>()

// Vite's dev server has no prerendered pages. Draw the prose offscreen only for search.
export function readText(draw: () => Element): string {
  const [root, dispose] = $$owned(draw)

  try {
    return guideText(root)
  } finally {
    dispose()
  }
}

export function guideIndex(url: string, fallback: () => Index): Promise<Index> {
  const existing = indexes.get(url)

  if (existing) return existing

  const index = import.meta.env.DEV
    ? Promise.resolve().then(fallback)
    : fetch(url)
        .then((response) => {
          if (!response.ok) throw new Error('could not load the guide index')

          return response.json() as Promise<Index>
        })
        .catch(fallback)

  indexes.set(url, index)

  return index
}
