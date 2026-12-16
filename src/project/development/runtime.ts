import { readFile } from 'node:fs/promises'
import { RUNTIME_MODULE } from '../../compiler/runtime-module.ts'

const developmentDirectory = new URL('./development/', import.meta.resolve(RUNTIME_MODULE))

export async function developmentRuntime(name: string): Promise<string> {
  if (!/^[\w-]+\.js$/.test(name)) throw new Error('invalid development runtime module')

  try {
    return await readFile(new URL(name, developmentDirectory), 'utf8')
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error

    return readFile(new URL('../' + name, developmentDirectory), 'utf8')
  }
}
