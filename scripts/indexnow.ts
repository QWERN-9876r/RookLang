import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SITE } from '../site/seo.ts'
import type { SearchManifest } from './search-artifact.ts'

export function indexNowKeyPath(key: string): string {
  if (!/^[\da-z-]{8,128}$/i.test(key)) throw new Error('Invalid IndexNow verification key')

  return `${key}.txt`
}

export function writeIndexNowKey(directory: string, key: string): void {
  if (key) writeFileSync(join(directory, indexNowKeyPath(key)), key)
}

export function changedSearchUrls(previous: SearchManifest, published: SearchManifest): string[] {
  return [...new Set([...Object.keys(published), ...Object.keys(previous)])]
    .filter((url) => previous[url] !== published[url])
    .sort()
}

export async function notifyIndexNow(
  key: string,
  previous: SearchManifest,
  published: SearchManifest,
  request = fetch,
): Promise<number> {
  const keyLocation = new URL(indexNowKeyPath(key), SITE).href
  const urlList = changedSearchUrls(previous, published)

  if (!urlList.length) return 0

  const host = new URL(SITE).hostname

  for (let offset = 0; offset < urlList.length; offset += 10_000) {
    const response = await request('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        host,
        key,
        keyLocation,
        urlList: urlList.slice(offset, offset + 10_000),
      }),
      signal: AbortSignal.timeout(15_000),
    })

    if (response.status !== 200 && response.status !== 202)
      throw new Error(`IndexNow rejected the update with HTTP ${response.status}`)
  }

  return urlList.length
}
