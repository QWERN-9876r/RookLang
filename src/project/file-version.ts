import { statSync, type Stats } from 'node:fs'

export type WatchDependencies = ReadonlyMap<string, string | null>

/** Inode and change time also detect replacements and edits that preserve the modification time. */
export function fileVersion(path: string): string | null {
  const stats = pathStats(path)

  return stats?.isFile() ? statVersion(stats) : null
}

export function pathStats(path: string): Stats | undefined {
  try {
    return statSync(path, { throwIfNoEntry: false })
  } catch {
    return undefined
  }
}

/** Watches missing paths as well as files: a missing directory can later hold a declaration. */
export function pathVersion(path: string): string | null {
  const stats = pathStats(path)

  return stats ? statVersion(stats) : null
}

export function statVersion(stats: Stats): string | null {
  return stats.nlink === 0 ? null : `${stats.ino}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.size}`
}
