import { existsSync, readFileSync } from 'node:fs'
import Module from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Use Node's package lookup (including scoped packages and self references), then
// select the ESM source. A private file must never be reachable through a fallback.
export function packageSource(
  fromFile: string,
  specifier: string,
): string | { error: string } | null {
  const parts = specifier.split('/')
  const name = parts.splice(0, specifier.startsWith('@') ? 2 : 1).join('/')
  const subpath = parts.length ? './' + parts.join('/') : '.'

  if (!name || name.includes('\\') || name.startsWith('.') || name.startsWith('#')) return null
  if (parts.some((part) => ['.', '..', 'node_modules'].includes(part))) return null

  try {
    const manifest = packageManifest(name, fromFile)

    if (!manifest && !specifier.endsWith('.rk')) return null
    if (!manifest)
      return {
        error: `cannot find package "${name}" for "${specifier}": install it or check the package name`,
      }

    const { exports } = JSON.parse(readFileSync(manifest, 'utf8')) as {
      exports?: Record<string, unknown>
    }

    const target = exports && typeof exports === 'object' ? select(exports, subpath) : null

    if (!specifier.endsWith('.rk') && !target?.endsWith('.rk')) return null
    if (!target)
      return {
        error: `"${specifier}" is not exported by "${name}": use a public .rk path from exports in package.json`,
      }
    if (!target.startsWith('./') || !target.endsWith('.rk'))
      return {
        error: `"${specifier}" does not point to a .rk source: check exports in package.json`,
      }
    if (
      target
        .slice(2)
        .split('/')
        .some((part) => ['.', '..', 'node_modules'].includes(decodeURIComponent(part)))
    )
      return null
    if (/%2f|%5c|\\/i.test(target)) return null

    return resolve(dirname(manifest), decodeURIComponent(target))
  } catch (error) {
    if (!specifier.endsWith('.rk')) return null
    if (error instanceof Error && 'code' in error && error.code === 'ERR_MODULE_NOT_FOUND')
      return {
        error: `cannot find package "${name}" for "${specifier}": install it or check the package name`,
      }

    return null
  }
}

function packageManifest(name: string, fromFile: string): string | undefined {
  const base = pathToFileURL(resolve(fromFile))

  // Bun exposes Node's module search paths but does not implement findPackageJSON.
  if (typeof Module.findPackageJSON === 'function') return Module.findPackageJSON(name, base)

  const paths = Module.createRequire(base).resolve.paths(name) ?? []

  for (const path of paths) {
    const manifest = join(path, name, 'package.json')

    if (existsSync(manifest)) return manifest
  }

  return undefined
}

function select(exports: Record<string, unknown>, subpath: string): string | null {
  if (Object.hasOwn(exports, subpath)) return source(exports[subpath])

  const patterns = Object.keys(exports)
    .filter((key) => key.startsWith('./') && key.includes('*'))
    .sort((a, b) => b.indexOf('*') - a.indexOf('*') || b.length - a.length)

  for (const pattern of patterns) {
    const [prefix, suffix] = pattern.split('*')

    if (
      prefix === undefined ||
      suffix === undefined ||
      !subpath.startsWith(prefix) ||
      !subpath.endsWith(suffix)
    )
      continue
    if (subpath.length <= prefix.length + suffix.length) continue

    const match = subpath.slice(prefix.length, subpath.length - suffix.length)

    return source(exports[pattern])?.replaceAll('*', () => match) ?? null
  }

  return null
}

function source(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    for (const item of value) {
      const target = source(item)

      if (target) return target
    }
  } else if (value && typeof value === 'object') {
    for (const [condition, item] of Object.entries(value)) {
      if (['import', 'node', 'default', 'node-addons'].includes(condition)) return source(item)
    }
  }

  return null
}
