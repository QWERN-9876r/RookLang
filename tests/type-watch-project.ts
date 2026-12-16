import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The JS stays fixed while its declaration and the alias used to check it are changed. */
export function typeWatchProject(root: string) {
  const write = (file: string, value: string) => writeFileSync(join(root, file), value)
  const alias = (type: 'number' | 'string') =>
    JSON.stringify({ compilerOptions: { paths: { '@contract': [`./${type}.d.ts`] } } })

  write('tsconfig.json', alias('number'))
  write('contracts.json', alias('number'))
  write('number.d.ts', 'export type Amount = number')
  write('string.d.ts', 'export type Amount = string')
  write('data.js', 'export const value = 7')
  write('data.d.ts', 'export { value } from "./value.js"')
  write('value.d.ts', 'export declare const value: number')
  write(
    'main.rk',
    'import { Amount } from "@contract"\n' +
      'import { value } from "./data.js"\n' +
      'export const selected Amount = value\n' +
      'console.log("value", selected)\n',
  )

  return {
    declaration: (type: 'number' | 'string') =>
      write('value.d.ts', `export declare const value: ${type}`),
    removeDeclaration: () => rmSync(join(root, 'value.d.ts')),
    config: (type: 'number' | 'string') => write('tsconfig.json', alias(type)),
    inheritConfig: () => write('tsconfig.json', '{"extends":"./contracts.json"}'),
    inherited: (type: 'number' | 'string') => write('contracts.json', alias(type)),
  }
}

/** A package whose types are resolved from a sibling directory in the workspace. */
export function monorepoTypeWatchProject(root: string) {
  const app = join(root, 'packages', 'app')
  const shared = join(root, 'shared')
  const declaration = join(shared, 'value.d.ts')
  const config = join(shared, 'contracts.json')

  mkdirSync(app, { recursive: true })
  mkdirSync(shared)
  writeFileSync(join(root, 'package.json'), '{"private":true,"workspaces":["packages/*"]}')
  writeFileSync(join(app, 'package.json'), '{"name":"app","type":"module"}')
  writeFileSync(join(app, 'tsconfig.json'), '{"extends":"../../shared/contracts.json"}')
  writeFileSync(join(app, 'data.js'), 'export const value = 7')
  writeFileSync(join(app, 'data.d.ts'), 'export { value } from "../../shared/value.js"')
  writeFileSync(join(shared, 'number.d.ts'), 'export type Amount = number')
  writeFileSync(join(shared, 'string.d.ts'), 'export type Amount = string')
  writeFileSync(
    join(app, 'main.rk'),
    'import { Amount } from "@contract"\n' +
      'import { value } from "./data.js"\n' +
      'export const selected Amount = value\n' +
      'console.log("value", selected)\n',
  )

  return {
    app,
    declaration,
    config,
    writeDeclaration: (type: 'number' | 'string') =>
      writeFileSync(declaration, `export declare const value: ${type}`),
    writeConfig: (type: 'number' | 'string') =>
      writeFileSync(
        config,
        JSON.stringify({ compilerOptions: { paths: { '@contract': [`./${type}.d.ts`] } } }),
      ),
  }
}
