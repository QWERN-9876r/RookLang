import type * as ast from './ast.ts'
import type { CheckOptions, ImportResult, ModuleExports } from './checker/checker.ts'
import { property, STRING } from './checker/types.ts'
import type { CoreCompileOptions } from './compile.ts'
import type { Diagnostic } from './diagnostics.ts'
import { isStyleModule, styleModule, unusedClasses, type StyleModule } from './css/style-modules.ts'

/**
 * The options of the checker for a program: its imports, with the CSS modules it imports, which
 * are read and parsed here (or what is wrong with them), and the library.
 */
export function prepareCheck(
  program: ast.Program,
  options: CoreCompileOptions,
): { styleModules: Map<string, StyleModule>; problems: Diagnostic[]; checkOptions: CheckOptions } {
  const { styleModules, problems } = readStyleModules(program, options.readStyleModule)
  const { importModule, importDeclarations, library } = options
  // A CSS module has a default export: an object with a string for each of its classes.
  const importStyles = (specifier: string): ImportResult => {
    const module = styleModules.get(specifier)

    return module
      ? { exports: styleModuleExports(specifier, module) }
      : importDeclarations?.(specifier)
  }

  return {
    styleModules,
    problems,
    checkOptions: {
      ...(importModule ? { importModule } : {}),
      importDeclarations: importStyles,
      ...(library ? { library } : {}),
      ...(options.markup === 'html' ? { server: true } : {}),
      ...(options.strictSharedAccess && { strictSharedAccess: true }),
    },
  }
}

/** The CSS modules that the program imports, read and parsed, or what is wrong with them. */
function readStyleModules(
  program: ast.Program,
  read: CoreCompileOptions['readStyleModule'],
): { styleModules: Map<string, StyleModule>; problems: Diagnostic[] } {
  const styleModules = new Map<string, StyleModule>()
  const problems: Diagnostic[] = []

  for (const statement of program.body) {
    if (statement.kind !== 'ImportDeclaration' || !isStyleModule(statement.source.value)) continue

    const { source } = statement
    const text = read?.(source.value) ?? null
    const problem = (message: string) =>
      problems.push({ message, start: source.start, end: source.end })

    if (text === null) {
      problem(
        read
          ? `cannot read the CSS module "${source.value}"`
          : 'CSS modules need files: build the program with rook build or Vite',
      )
      continue
    }

    const module = styleModule(text)

    for (const message of module.problems) problem(`${source.value}: ${message}`)
    styleModules.set(source.value, module)
  }

  return { styleModules, problems }
}

function styleModuleExports(specifier: string, module: StyleModule): ModuleExports {
  const members = new Map([...module.classes.keys()].map((name) => [name, property(STRING)]))
  const name = specifier.split('/').at(-1)!

  return {
    values: new Map([['default', { kind: 'object', name, members, call: null }]]),
    types: new Map(),
  }
}

export function unusedStyleClasses(
  program: ast.Program,
  styleModules: ReadonlyMap<string, StyleModule>,
): Diagnostic[] {
  const found: Diagnostic[] = []

  for (const statement of program.body) {
    if (statement.kind !== 'ImportDeclaration' || !statement.defaultImport) continue

    const module = styleModules.get(statement.source.value)

    if (!module) continue
    for (const name of unusedClasses(program, statement.defaultImport.name, module)) {
      found.push({
        message: `class "${name}" of ${statement.source.value} is never used`,
        start: statement.source.start,
        end: statement.source.end,
      })
    }
  }

  return found
}
