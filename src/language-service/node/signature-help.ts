import type * as ast from '../../compiler/ast.ts'
import { check } from '../../compiler/checker/checker.ts'
import { callSignature } from '../../compiler/checker/helpers.ts'
import { awaitedResults } from '../../compiler/checker/promise.ts'
import {
  arrayOf,
  constructorOf,
  containsTypeParam,
  isAssignable,
  resultsToString,
  typeToString,
  type FunctionType,
  type Type,
} from '../../compiler/checker/types.ts'
import type { CoreCompileOptions } from '../../compiler/compile.ts'
import { prepareCheck } from '../../compiler/prepare-check.ts'
import { tokenize } from '../../compiler/lexer/lexer.ts'
import type { Token } from '../../compiler/lexer/token.ts'
import { ImportLocations } from './navigation.ts'
import { parse } from '../../compiler/parser/parser.ts'
import { SourceFile } from '../../compiler/source.ts'
import { signatureParameters } from '../../project/typescript/signature-parameters.ts'
import { forEachChild } from '../../compiler/ast/walk.ts'

export interface SignatureHelp {
  signatures: { label: string; parameters: { label: [number, number] }[] }[]
  activeSignature: number
  activeParameter: number
}

type Call = ast.CallExpression | ast.NewExpression
interface Arguments {
  opening: Token
  closing?: Token
  commas: number[]
}

export function signatureHelpModule(
  source: string,
  offset: number,
  core: CoreCompileOptions,
  filename?: string,
): SignatureHelp | null {
  const tokens = tokenize(source).tokens
  const frames = argumentLists(tokens, offset)

  if (frames.length === 0) return null

  const parsed = parse(source, { markup: core.markup, preserveHooks: true })

  for (const frame of frames) {
    let program = parsed.program
    let call = findCall(program, frame.opening, tokens)

    if (!call) {
      // While typing, the parser can lose the entire statement containing an incomplete call.
      const end = frame.closing?.start ?? offset
      const repaired =
        source.slice(0, frame.opening.end) + (frame.closing ? '' : ')') + source.slice(end)
      const scratch = repaired + '\n' + missingClosers(tokenize(repaired).tokens)

      program = parse(scratch, { markup: core.markup, preserveHooks: true }).program
      call = findCall(program, frame.opening, tokenize(scratch).tokens)
    }

    if (!call) continue

    const name =
      call.callee.kind === 'Identifier'
        ? call.callee
        : call.callee.kind === 'MemberExpression'
          ? call.callee.property
          : undefined
    const { checkOptions } = prepareCheck(program, core)
    const { types, symbol } = check(program, { ...checkOptions, navigationAt: name?.start })
    const callee = types.get(call.callee)
    const constructor = call.kind === 'NewExpression'
    const signature =
      (callee && (constructor ? construct(callee) : callSignature(callee))) ?? symbol?.signature

    if (!signature) continue

    const imports = new ImportLocations(
      new SourceFile(filename ?? '', source),
      program,
      core.markup,
    )
    const declaration =
      symbol?.declarationNode ??
      (symbol?.declaration &&
        imports.follow(imports.at(symbol.declaration.start), symbol.space)?.declaration)
    const parameters =
      declaration?.kind === 'FuncDeclaration' ||
      declaration?.kind === 'MethodDeclaration' ||
      declaration?.kind === 'MethodSignature'
        ? declaration.params
        : constructor && declaration?.kind === 'ClassDeclaration'
          ? declaration.members.find((member) => member.kind === 'ConstructorDeclaration')?.params
          : undefined
    const active = frame.commas.filter(
      (comma) =>
        comma < offset && !call.arguments.some((arg) => arg.start < comma && comma < arg.end),
    ).length
    const signatures = [signature, ...(signature.overloads ?? [])]
    const accepts = (each: FunctionType) => each.rest !== null || active < each.params.length
    const compatible = signatures.findIndex(
      (each) =>
        accepts(each) &&
        call.arguments.slice(0, active).every((arg, index) => {
          if (arg.kind === 'SpreadElement') return true

          const given = types.get(arg)
          const expected = each.params[index] ?? each.rest

          return (
            !given ||
            !expected ||
            containsTypeParam(expected, new Set(each.typeParams)) ||
            isAssignable(given, expected)
          )
        }),
    )
    const candidate = compatible >= 0 ? compatible : signatures.findIndex(accepts)
    const selected = signatures[Math.max(0, candidate)]!

    return {
      signatures: signatures.map((each) =>
        describe(
          name?.name ?? '',
          each,
          parameters,
          constructor,
          (declaration?.kind === 'FuncDeclaration' || declaration?.kind === 'MethodDeclaration') &&
            declaration.async === true,
        ),
      ),
      activeSignature: Math.max(0, candidate),
      activeParameter: Math.min(
        active,
        Math.max(0, selected.params.length + Number(selected.rest !== null) - 1),
      ),
    }
  }

  return null
}

function construct(type: Type): FunctionType | undefined {
  if (type.kind === 'classValue') return constructorOf(type.info).type
  if (type.kind === 'object') return type.construct

  return undefined
}

const closingOf = new Map<Token['kind'], Token['kind']>([
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
])

function missingClosers(tokens: Token[]): string {
  const stack: Token['kind'][] = []

  for (const { kind } of tokens) {
    const close = closingOf.get(kind)

    if (close) stack.push(close)
    else if (kind === stack.at(-1)) stack.pop()
  }

  return stack.reverse().join('')
}

function argumentLists(tokens: Token[], offset: number): Arguments[] {
  const stack: { kind: Token['kind']; args?: Arguments }[] = []
  let active: Arguments[] | undefined

  for (const token of tokens) {
    if (!active && token.start >= offset)
      active = stack.flatMap(({ args }) => (args ? [args] : [])).reverse()

    if (closingOf.has(token.kind)) {
      stack.push({
        kind: token.kind,
        args: token.kind === '(' ? { opening: token, commas: [] } : undefined,
      })
    } else if (token.kind === ',' && token.start < offset) {
      stack.at(-1)?.args?.commas.push(token.start)
    } else {
      const close =
        token.kind === ')' ? '(' : token.kind === ']' ? '[' : token.kind === '}' ? '{' : null
      const frame = stack.at(-1)

      if (close && frame?.kind === close) {
        if (frame.args) frame.args.closing = token
        stack.pop()
      }
    }
  }

  return active ?? []
}

function findCall(program: ast.Program, opening: Token, tokens: Token[]): Call | undefined {
  let found: Call | undefined
  const visit = (node: ast.Node): void => {
    if (node.start > opening.start || node.end <= opening.start) return
    if (node.kind === 'CallExpression' || node.kind === 'NewExpression') {
      const after =
        node.kind === 'CallExpression'
          ? (node.typeArgs?.at(-1)?.end ?? node.callee.end)
          : node.callee.end
      const token = tokens.find((token) => token.start >= after && token.kind === '(')

      if (token?.start === opening.start) found = node
    }

    forEachChild(node, visit)
  }

  visit(program)

  return found
}

function describe(
  name: string,
  signature: FunctionType,
  written: ast.Parameter[] | undefined,
  constructor: boolean,
  async: boolean,
) {
  const generics = signature.typeParams.map((param) =>
    param.constraint ? `${param.name} ${typeToString(param.constraint)}` : param.name,
  )
  let label = `${constructor ? 'new ' : async ? 'async func ' : 'func '}${name}${generics.length ? `<${generics.join(', ')}>` : ''}(`
  const names = signatureParameters.get(signature)
  const params = signature.params.map((type, i) =>
    parameter(type, written?.[i]?.name.name ?? names?.[i], false, i >= signature.required),
  )

  if (signature.rest)
    params.push(
      parameter(
        arrayOf(signature.rest),
        written?.at(-1)?.rest ? written.at(-1)?.name.name : names?.at(-1),
        true,
        false,
      ),
    )

  const parameters = params.map((param, i): { label: [number, number] } => {
    if (i !== 0) label += ', '

    const start = label.length

    label += param

    return { label: [start, label.length] }
  })

  return {
    label:
      label +
      ')' +
      (constructor
        ? ''
        : resultsToString(async ? awaitedResults(signature.results) : signature.results)),
    parameters,
  }
}

function parameter(type: Type, name: string | undefined, rest: boolean, optional: boolean): string {
  return `${rest ? '...' : ''}${name ? name + ' ' : ''}${typeToString(type)}${optional ? ' = ...' : ''}`
}
