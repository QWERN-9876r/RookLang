import type * as ast from '../ast.ts'
import { inferContext } from '../analysis/context-needs.ts'
import { checkUnusedHooks } from '../analysis/hooks.ts'
import { checkExtensions } from './extensions.ts'
import { NavigationChecker } from './navigation.ts'
import type { CheckOptions, CheckResult } from './context.ts'

export type {
  CheckOptions,
  CheckResult,
  Completion,
  CompletionContext,
  CompletionResult,
  ImportResult,
  Library,
  ModuleExports,
  TextEdit,
} from './context.ts'

// The type checker of a module; its layers are listed in base.ts.

class Checker extends NavigationChecker {
  run(): CheckResult {
    this.checkStatementList(this.program.body, true)
    for (const [use, signature] of this.options.extensionArguments ?? []) {
      this.checkArguments(signature, use.arguments, use)
    }

    this.checkEndlessRecursion()
    this.checkIterators()
    this.checkHtmlTags()
    this.checkServerModule()
    this.checkClosing()
    this.checkTypeValues()
    this.checkSharedAccess()
    this.diagnostics.sort((a, b) => a.start - b.start)
    this.warnings.sort((a, b) => a.start - b.start)

    const declarations = this.collectDeclarations()
    const symbol = this.symbolAt()

    return {
      diagnostics: this.diagnostics,
      warnings: this.warnings,
      ...declarations,
      types: this.checkedTypes,
      typeValues: this.typeValues,
      goroutineFacts: this.goroutineFacts,
      dataClasses: this.dataClasses(),
      ...(this.completion ? { completion: this.completion } : {}),
      ...(symbol ? { symbol } : {}),
      ...(this.options.navigationAll ? { references: [...this.referenceIndex.values()] } : {}),
    }
  }

  /** The names of the module that are data classes: its own, and those it imports. */
  private dataClasses(): Set<string> {
    const names = new Set<string>()

    for (const statement of this.program.body) {
      const declared =
        statement.kind === 'ClassDeclaration'
          ? [statement.name.name]
          : statement.kind === 'ImportDeclaration'
            ? statement.namedImports.map((specifier) => specifier.local.name)
            : []

      for (const name of declared) {
        const type = this.lookupValue(name)?.type

        if (type?.kind === 'classValue' && type.info.data === true) names.add(name)
      }
    }

    return names
  }
}

export function check(program: ast.Program, options: CheckOptions = {}): CheckResult {
  return checkExtensions(program, options, checkRaw)
}

function checkRaw(program: ast.Program, options: CheckOptions): CheckResult {
  const checkedProgram = checkUnusedHooks(program)

  inferContext(checkedProgram, options.importModule)

  return new Checker(checkedProgram, options).run()
}
