import type * as ast from '../ast.ts'
import { arrayName, isGoFor, loopParams, partFunction } from './go-for.ts'
import { declaredNames, freeNames } from './names.ts'
import { forEachChild } from '../ast/walk.ts'
import type { SnapshotCall, SnapshotLoop } from './struct-snapshots.ts'

// Goroutines: `go work(x)` calls a function in a worker. The worker loads a module of its own
// with the functions that `go` calls and the declarations of the module that their code reaches,
// but not the rest of the module: its top-level code would run again there, and a worker has no
// `document`. The imports that this code uses are imported there too. A function literal,
// `go func(x) { ... }(y)`, becomes a function of the worker module, `$$goroutine0`, and the local
// names it uses are passed to it first, as copies. So is the body of `go for`, which becomes a
// function that loops over a part of the array (go-for.ts).

/** What runs as a goroutine: the call of `go`, or the body of `go for`. */
export type Goroutine = ast.GoExpression | ast.ForInStatement

/** What a goroutine reaches from the function it calls. */
export interface Reach {
  /** Top-level declarations of the module, in source order. */
  statements: ast.Statement[]
  /** Imported names, by their import declarations. */
  imports: Map<ast.ImportDeclaration, Set<string>>
  /** `let` variables of the module: a worker does not share them. */
  lets: string[]
  /** Components, decorators or markup, which need a document: the first one found. */
  markup: string | null
}

/** Every `go` expression and `go for` loop of the program, nested ones too. */
export function goroutines(program: ast.Program): Goroutine[] {
  const found: Goroutine[] = []
  const visit = (node: ast.Node) => {
    if (node.kind === 'GoExpression' || isGoFor(node)) found.push(node)
    forEachChild(node, visit)
  }

  visit(program)

  return found
}

export interface GoroutineFacts {
  captures: Pick<WeakMap<Goroutine, string[]>, 'get'>
  snapshotCalls: Pick<WeakMap<ast.GoExpression, SnapshotCall>, 'get'>
  snapshotLoops: Pick<WeakMap<ast.ForInStatement, SnapshotLoop>, 'get'>
}

/** Worker names follow source order, including literals and parallel loops. */
export function goroutineTargets(program: ast.Program): Map<Goroutine, string> {
  const targets = new Map<Goroutine, string>()
  let literal = 0

  for (const node of goroutines(program)) {
    if (node.kind === 'ForInStatement' || node.call.callee.kind === 'FuncExpression') {
      targets.set(node, `$$goroutine${literal++}`)
    } else if (node.call.callee.kind === 'Identifier') targets.set(node, node.call.callee.name)
  }

  return targets
}

/**
 * The local names that the literal of a `go` or a `go for` gets first: those the checker found.
 * Code that was not checked passes the names that the code uses and the declaration around it
 * declares, but not the array of `go for`, which goes in parts.
 */
export function goCaptures(
  program: ast.Program,
  node: Goroutine,
  captures: GoroutineFacts['captures'] | undefined,
): string[] {
  const recorded = captures?.get(node)

  if (recorded) return recorded

  const literal =
    node.kind === 'ForInStatement'
      ? { params: loopParams(node), body: node.body }
      : (node.call.callee as ast.FuncExpression)
  const array = node.kind === 'ForInStatement' ? arrayName(node) : null
  const outer = program.body.find((each) => each.start <= node.start && node.end <= each.end)
  const module = new Set(program.body.flatMap(declaredBy))
  const local = outer
    ? declaredNames({ kind: 'BlockStatement', body: [outer], start: outer.start, end: outer.end })
    : new Set<string>()

  return [...freeNames(literal)].filter(
    (name) => local.has(name) && !module.has(name) && name !== array,
  )
}

/** Parameters for the local names that a literal of `go` gets first. */
export function goParams(literal: ast.FuncExpression, names: string[]): ast.Parameter[] {
  const at = { start: literal.start, end: literal.start }

  return names.map((name) => ({
    kind: 'Parameter',
    name: { kind: 'Identifier', name, ...at },
    type: null,
    defaultValue: null,
    ...at,
  }))
}

/**
 * The functions of the literals of `go`, with the local names they use as their first parameters,
 * and of the `go for` loops.
 */
function literalFunctions(
  program: ast.Program,
  targets: ReadonlyMap<Goroutine, string>,
  captures: GoroutineFacts['captures'] | undefined,
): ast.FuncDeclaration[] {
  return [...targets].flatMap(([node, name]): ast.FuncDeclaration[] => {
    if (node.kind === 'ForInStatement') {
      return [partFunction(node, name, goCaptures(program, node, captures))]
    }

    const literal = node.call.callee

    if (literal.kind !== 'FuncExpression') return []

    const at = { start: literal.start, end: literal.start }
    const params = goParams(literal, goCaptures(program, node, captures))

    return [
      {
        kind: 'FuncDeclaration',
        exported: false,
        isPublic: false,
        ...(literal.async ? { async: true } : {}),
        name: { kind: 'Identifier', name: name, ...at },
        typeParams: [],
        params: [...params, ...literal.params],
        results: literal.results,
        body: literal.body,
        start: literal.start,
        end: literal.end,
      },
    ]
  })
}

/** What the code of the functions `names` reaches in the module, through the names it uses. */
export function reach(program: ast.Program, names: Iterable<string>): Reach {
  const declarations = new Map<string, ast.Statement>()
  const importsByName = new Map<string, ast.ImportDeclaration>()

  for (const statement of program.body) {
    for (const name of declaredBy(statement)) declarations.set(name, statement)
  }

  const result: Reach = { statements: [], imports: new Map(), lets: [], markup: null }
  const reached = new Set<ast.Statement>()
  const queue = [...names]
  const seen = new Set(queue)

  for (const statement of program.body) {
    if (statement.kind !== 'ImportDeclaration') continue
    for (const name of importedNames(statement)) importsByName.set(name, statement)
  }

  for (let i = 0; i < queue.length; i++) {
    const name = queue[i]!
    const imported = importsByName.get(name)

    if (imported) {
      const used = result.imports.get(imported) ?? new Set()

      used.add(name)
      result.imports.set(imported, used)
      continue
    }

    const statement = declarations.get(name)

    if (!statement) continue
    if (statement.kind === 'VariableDeclaration' && statement.keyword !== 'const') {
      result.lets.push(name)
      continue
    }

    if (statement.kind === 'ComponentDeclaration' || statement.kind === 'DecoratorDeclaration') {
      result.markup ??= `the ${statement.kind === 'ComponentDeclaration' ? 'component' : 'decorator'} "${name}"`
      continue
    }

    if (reached.has(statement)) continue
    reached.add(statement)
    if (hasMarkup(statement)) result.markup ??= `the markup in "${name}"`
    for (const used of usedNames(statement)) {
      if (!seen.has(used)) {
        seen.add(used)
        queue.push(used)
      }
    }
  }

  result.statements = program.body.filter((statement) => reached.has(statement))

  return result
}

/**
 * The program of the worker module: the imports and the declarations that the functions `targets`
 * reach, unexported, since the worker module is only loaded by the worker.
 */
export function workerProgram(
  program: ast.Program,
  targets: ReadonlyMap<Goroutine, string>,
  dataClasses: Iterable<string>,
  captures: GoroutineFacts['captures'] | undefined,
): ast.Program {
  const lifted = {
    ...program,
    body: [...program.body, ...literalFunctions(program, targets, captures)],
  }
  // The data classes come too, so that their instances get their class here (runtime/classes.js).
  const { statements, imports } = reach(lifted, [...new Set(targets.values()), ...dataClasses])
  const body: ast.Statement[] = []

  for (const [statement, names] of imports) {
    body.push({
      ...statement,
      defaultImport: statement.defaultImport && keep(statement.defaultImport, names),
      namespaceImport: statement.namespaceImport && keep(statement.namespaceImport, names),
      namedImports: statement.namedImports.filter((specifier) => names.has(specifier.local.name)),
    })
  }

  for (const statement of statements) {
    body.push('exported' in statement ? { ...statement, exported: false } : statement)
  }

  return { ...program, body }
}

function keep(name: ast.Identifier, names: ReadonlySet<string>): ast.Identifier | null {
  return names.has(name.name) ? name : null
}

function declaredBy(statement: ast.Statement): string[] {
  switch (statement.kind) {
    case 'VariableDeclaration':
      return statement.names.map((name) => name.name)

    case 'FuncDeclaration':
    case 'ClassDeclaration':
    case 'ComponentDeclaration':
    case 'DecoratorDeclaration':
      return [statement.name.name]

    default:
      return []
  }
}

function importedNames(statement: ast.ImportDeclaration): string[] {
  return [
    ...(statement.defaultImport ? [statement.defaultImport.name] : []),
    ...(statement.namespaceImport ? [statement.namespaceImport.name] : []),
    ...statement.namedImports.map((specifier) => specifier.local.name),
  ]
}

/** The names that the code of a top-level declaration uses; not those of members or keys. */
function usedNames(statement: ast.Statement): Set<string> {
  const block = (body: ast.Statement[]): ast.BlockStatement => ({
    kind: 'BlockStatement',
    body,
    start: statement.start,
    end: statement.end,
  })

  switch (statement.kind) {
    case 'FuncDeclaration':
      return freeNames(statement)

    case 'VariableDeclaration':
      return freeNames({ params: [], body: block([statement]) })

    case 'ClassDeclaration': {
      const names = new Set<string>()
      const add = (found: Set<string>) => found.forEach((name) => names.add(name))

      if (statement.superClass) {
        add(freeNames({ params: [], body: block([expression(statement.superClass)]) }))
      }

      for (const member of statement.members) {
        if (member.kind === 'FieldDeclaration') {
          if (member.value) add(freeNames({ params: [], body: block([expression(member.value)]) }))
        } else if (member.body) {
          add(freeNames({ params: member.params, body: member.body }))
        }
      }

      return names
    }

    default:
      return new Set()
  }
}

function expression(node: ast.Expression): ast.ExpressionStatement {
  return { kind: 'ExpressionStatement', expression: node, start: node.start, end: node.end }
}

function hasMarkup(node: ast.Node): boolean {
  if (node.kind === 'ElementExpression') return true

  let found = false

  forEachChild(node, (child) => {
    found ||= hasMarkup(child)
  })

  return found
}
