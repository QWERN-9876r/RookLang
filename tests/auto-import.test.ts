import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { complete, importFixes, type CompletionList, type TextEdit } from '../src/index.ts'
import { markupProject } from './project.ts'

// Imports that the editor adds: completion of the names that other modules of the package export,
// and quick fixes for names that are not defined. `‸` marks the cursor.

const LIB = `export func formatDate(date Date) string { return date.toISOString() }
export const LIMIT = 10
export interface User { name string }
export class Account {}
export comp Avatar(user User) { return <img alt={user.name} /> }
export dec tracked() {}
func hidden() {}
`

/** A project with `lib.rk`, `ui/button.rk` and the files given, by their paths. */
function project(files: Record<string, string> = {}): string {
  const dir = markupProject('rook-auto-import-')

  mkdirSync(join(dir, 'ui'))
  mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true })
  writeFileSync(join(dir, 'lib.rk'), LIB)
  writeFileSync(join(dir, 'ui', 'button.rk'), 'export comp Button() { return <button /> }\n')
  writeFileSync(join(dir, 'node_modules', 'pkg', 'dep.rk'), 'export func fromPackage() {}\n')
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text)

  return dir
}

function completeAt(dir: string, text: string, file = 'app.rk'): CompletionList {
  return complete(text.replace('‸', ''), text.indexOf('‸'), { filename: join(dir, file) })
}

/** The names offered with an import, as `name specifier`. */
function imported(dir: string, text: string, file?: string): string[] {
  return completeAt(dir, text, file).items.flatMap((item) =>
    item.import ? [`${item.name} ${item.import.specifier}`] : [],
  )
}

function apply(source: string, { start, end, text }: TextEdit): string {
  return source.slice(0, start) + text + source.slice(end)
}

/** The module after choosing the item `name`, with its import. */
function choose(dir: string, text: string, name: string): string {
  const item = completeAt(dir, text).items.find((each) => each.name === name)

  if (!item?.import) throw new Error(`no import of ${name}`)

  return apply(text.replace('‸', ''), item.import.edit)
}

describe('completion with imports', () => {
  const dir = project()

  it('offers the exported names that fit where the cursor is', () => {
    expect(imported(dir, 'func main() {\n    form‸\n}\n')).toEqual([
      'formatDate ./lib.rk',
      'LIMIT ./lib.rk',
      'Account ./lib.rk',
      'Avatar ./lib.rk',
      'Button ./ui/button.rk',
    ])
    expect(imported(dir, 'let user U‸\n')).toEqual(['User ./lib.rk', 'Account ./lib.rk'])
    expect(imported(dir, 'comp App() {\n    return <Av‸ />\n}\n')).toEqual([
      'Avatar ./lib.rk',
      'Button ./ui/button.rk',
    ])
    // Members, attributes and names being declared are not names of modules.
    expect(imported(dir, 'let user = {name: "a"}\nconsole.log(user.n‸)\n')).toEqual([])
    expect(imported(dir, 'let for‸\n')).toEqual([])
  })

  it('gives the kind of each name', () => {
    const items = completeAt(dir, 'func main() {\n    ‸\n}\n').items.filter((item) => item.import)

    expect(items.map((item) => `${item.name} ${item.kind}`)).toEqual([
      'formatDate function',
      'LIMIT constant',
      'Account class',
      'Avatar component',
      'Button component',
    ])
  })

  it('does not offer names in scope, nor those of packages or of the module itself', () => {
    const text =
      'import { formatDate } from "./lib.rk"\n\nexport func local() {}\nfunc main() {\n    ‸\n}\n'

    expect(imported(dir, text)).toEqual([
      'LIMIT ./lib.rk',
      'Account ./lib.rk',
      'Avatar ./lib.rk',
      'Button ./ui/button.rk',
    ])
  })

  it('keeps auto-imports inside the current package, including when packages are nested', () => {
    const nested = project()

    mkdirSync(join(nested, 'packages', 'child'), { recursive: true })
    writeFileSync(join(nested, 'packages', 'child', 'package.json'), '{}')
    writeFileSync(join(nested, 'packages', 'child', 'lib.rk'), 'export func child() {}')

    expect(imported(nested, 'ch‸')).not.toContain('child ./packages/child/lib.rk')
    expect(imported(nested, 'ch‸', 'packages/child/app.rk')).toEqual(['child ./lib.rk'])
    expect(imported(nested, 'fo‸', 'packages/child/app.rk')).not.toContain(
      'formatDate ../../lib.rk',
    )
  })

  it('lists a name only once when multiple re-exports expose the same declaration', () => {
    const dir = project({
      'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./*"]}}}',
      'index.rk': 'export * from "@/lib.rk"\nexport { formatDate } from "@/lib.rk"\n',
    })
    const items = imported(dir, 'form‸')

    expect(items.filter((item) => item === 'formatDate ./')).toEqual(['formatDate ./'])
    expect(items).toContain('formatDate ./lib.rk')
  })

  it('offers the names that a module passes on with export ... from', () => {
    const barrel = project({
      // A module that passes on its own names makes no cycle.
      'index.rk': 'export { formatDate as format } from "./lib.rk"\nexport * from "./index.rk"\n',
    })

    expect(imported(barrel, 'func main() {\n    form‸\n}\n')).toContain('format ./')
  })

  it('writes the path from the directory of the module', () => {
    expect(imported(dir, 'func main() {\n    form‸\n}\n', 'ui/form.rk')).toContain(
      'formatDate ../lib.rk',
    )
  })

  it('puts a new import at the start of a module without imports', () => {
    expect(choose(dir, 'func main() {\n    form‸\n}\n', 'formatDate')).toBe(
      'import { formatDate } from "./lib.rk"\n\nfunc main() {\n    form\n}\n',
    )
  })

  it('puts a new import after the last one', () => {
    const text = 'import { readFileSync } from "node:fs"\n\nfunc main() {\n    ‸\n}\n'

    expect(choose(dir, text, 'Button')).toBe(
      'import { readFileSync } from "node:fs"\nimport { Button } from "./ui/button.rk"\n\nfunc main() {\n    \n}\n',
    )
  })

  it('adds the name to an import of the same module', () => {
    const text = 'import { LIMIT } from "./lib.rk"\n\nlet a Us‸\n'

    expect(choose(dir, text, 'User')).toBe('import { LIMIT, User } from "./lib.rk"\n\nlet a Us\n')
  })

  it('completes and imports a decorator when @ has just been typed', () => {
    expect(imported(dir, '@‸')).toEqual(['tracked ./lib.rk'])
    expect(choose(dir, '@tr‸\ncomp App() { return <div /> }', 'tracked')).toBe(
      'import { tracked } from "./lib.rk"\n\n@tr\ncomp App() { return <div /> }',
    )
    expect(imported(dir, 'dec wrapper() includes tr‸ {}')).toEqual(['tracked ./lib.rk'])
  })

  it('keeps a file header, CRLF and an existing import alias', () => {
    const alias = project({ 'tsconfig.json': '{"compilerOptions":{"paths":{"@/*":["./*"]}}}' })

    expect(choose(alias, 'import { LIMIT } from "@/lib.rk"\nlet a Us‸', 'User')).toBe(
      'import { LIMIT, User } from "@/lib.rk"\nlet a Us',
    )
    expect(choose(dir, '\uFEFF// file header\r\n\r\nlet a Us‸\r\n', 'User')).toBe(
      '\uFEFF// file header\r\nimport { User } from "./lib.rk"\r\n\r\nlet a Us\r\n',
    )
  })

  it('places the import before code that shares the line with the existing import', () => {
    const source = 'import "./setup.rk"; let a Us‸'

    expect(choose(dir, source, 'User')).toBe(
      'import "./setup.rk";\nimport { User } from "./lib.rk"\nlet a Us',
    )
  })

  it('sees changes of the modules on disk', () => {
    const changing = project({ 'extra.rk': 'export func first() {}\n' })

    expect(imported(changing, 'func main() {\n    ‸\n}\n')).toContain('first ./extra.rk')
    writeFileSync(join(changing, 'extra.rk'), 'export func second() {}\n// changed\n')
    expect(imported(changing, 'func main() {\n    ‸\n}\n')).toContain('second ./extra.rk')
  })

  it('refreshes names passed through another module when only the original changes', () => {
    const changing = project({
      'extra.rk': 'export func first() {}\n',
      'index.rk': 'export * from "./extra.rk"\n',
    })
    const text = 'func main() {\n    ‸\n}\n'

    expect(imported(changing, text)).toContain('first ./')
    writeFileSync(join(changing, 'extra.rk'), 'export func second() {}\n')
    expect(imported(changing, text)).toContain('second ./')
    expect(imported(changing, text)).not.toContain('first ./')
  })
})

describe('quick fixes', () => {
  const dir = project({ 'other.rk': 'export func formatDate() {}\n' })
  const file = join(dir, 'app.rk')

  it('import a value, a type, a component or a decorator that is not defined', () => {
    const titles = (message: string) => importFixes('', file, message).map((fix) => fix.title)

    expect(titles('"formatDate" is not defined')).toEqual([
      'Add import { formatDate } from "./lib.rk"',
      'Add import { formatDate } from "./other.rk"',
    ])
    expect(titles('unknown type "User"')).toEqual(['Add import { User } from "./lib.rk"'])
    expect(titles('unknown component <Button>')).toEqual([
      'Add import { Button } from "./ui/button.rk"',
    ])
    expect(titles('unknown decorator @tracked')).toEqual(['Add import { tracked } from "./lib.rk"'])
  })

  it('only for names that are exported in the namespace of the error', () => {
    expect(importFixes('', file, '"hidden" is not defined')).toEqual([])
    expect(importFixes('', file, '"User" is not defined')).toEqual([])
    expect(importFixes('', file, 'cannot use number as string')).toEqual([])
  })

  it('edit the imports of the module', () => {
    const source = 'import { LIMIT } from "./lib.rk"\nimport "./setup.rk"\n\nlet a Account\n'
    const [fix] = importFixes(source, file, 'unknown type "Account"')

    expect(apply(source, fix!.edit)).toBe(
      'import { LIMIT, Account } from "./lib.rk"\nimport "./setup.rk"\n\nlet a Account\n',
    )
  })
})

describe('module completion', () => {
  const dir = project({
    'ui/index.rk': 'export { Button } from "./button.rk"\nexport { User, LIMIT } from "../lib.rk"',
  })

  it('completes names from the selected module, excluding names already listed', () => {
    const list = completeAt(dir, 'export { LIMIT, Bu‸tton } from "./ui"')

    expect(list.items.map((item) => item.name)).toEqual(['Button', 'User'])
    expect(list.replaceEnd).toBe('export { LIMIT, Button'.length)
    expect(completeAt(dir, 'import { ‸ } from "/ui"').items.map((item) => item.name)).toContain(
      'Button',
    )

    const unfinished = completeAt(dir, 'export { Bu‸').items.find((item) => item.name === 'Button')

    expect(unfinished?.insertText).toBe('Button } from "./ui/button.rk"')
  })

  it('offers directory entries for re-exports and automatic imports', () => {
    const paths = completeAt(dir, 'export * from "/u‸"').items.map((item) => item.name)

    expect(paths).toContain('/ui')
    expect(paths).not.toContain('/ui/index.rk')
    expect(
      completeAt(dir, 'export { Button } from "./u‸').items.map((item) => item.name),
    ).toContain('./ui')
    expect(imported(dir, 'func main() {\n    Bu‸\n}')).toContain('Button ./ui')
    expect(choose(dir, 'import { LIMIT } from "./ui"\nlet a Us‸', 'User')).toBe(
      'import { LIMIT, User } from "./ui"\nlet a Us',
    )
  })
})
