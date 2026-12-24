import type * as ast from '../ast.ts'
import { placeOf, type ComponentInfo } from './context.ts'
import { FunctionChecker } from './functions.ts'
import { expectsLiteral, callName, isUntyped } from './helpers.ts'
import { integerLiteral } from './integers.ts'
import {
  ANY,
  arrayOf,
  BIGINT,
  BOOL,
  hasUntypedBase,
  instanceMembers,
  isAssignable,
  literal,
  nonNull,
  NULL,
  nullable,
  NUMBER,
  STRING,
  typeToString,
  UNKNOWN,
  type ComponentType,
  type Member,
  type Type,
} from './types.ts'

// Expressions: names, `this`, literals of arrays and objects; the operators are in operators.ts.

export abstract class ExpressionChecker extends FunctionChecker {
  /** The type of a component used as a value; implemented by ComponentValueChecker. */
  protected abstract componentValue(info: ComponentInfo): ComponentType

  /** `go work(x)`: a Promise of the result; implemented by GoroutineChecker. */
  protected abstract checkGo(node: ast.GoExpression): Type

  /** `chan<number>(10)`; implemented by ChannelChecker. */
  protected abstract checkChan(node: ast.ChanExpression): Type

  protected abstract checkStreamChan(node: ast.StreamChanExpression): Type

  protected abstract checkQueue(node: ast.QueueExpression): Type

  protected abstract checkTopic(node: ast.TopicExpression): Type

  protected abstract checkDecode(node: ast.DecodeExpression): Type

  /** `[1, 2]`; implemented by ArrayLiteralChecker. */
  protected abstract checkArrayLiteral(node: ast.ArrayLiteral, expected: Type | null): Type

  protected abstract checkTryExpression(node: ast.TryExpression): Type
  protected abstract checkTaggedTemplate(node: ast.TaggedTemplateExpression): Type

  /** `byte[]("text")`; implemented by BytesChecker. */
  protected abstract checkConversion(node: ast.ConversionExpression): Type

  protected abstract checkMake(node: ast.MakeExpression): Type

  /** The type of an expression that must be a single value (not `void` or several results). */
  protected override checkValue(node: ast.Expression, expected: Type | null = null): Type {
    return this.single(this.checkExpression(node, expected), node)
  }

  protected single(type: Type, node: ast.Expression): Type {
    if (type.kind === 'tuple') {
      this.error(
        `${callName(node)} returns ${type.types.length} values: unpack them, e.g. "const a, b = ..."`,
        node,
      )

      return UNKNOWN
    }

    if (type.kind === 'void') {
      this.error(`${callName(node)} does not return a value`, node)

      return UNKNOWN
    }

    return type
  }

  /** `expected` is the type the context wants, used to type literals and arrow functions. */
  protected override checkExpression(node: ast.Expression, expected: Type | null): Type {
    const type = integerLiteral(node, expected) ?? this.computeType(node, expected)

    this.checkedTypes.expression(node, type)

    return type
  }

  protected computeType(node: ast.Expression, expected: Type | null): Type {
    switch (node.kind) {
      case 'Identifier':
        return this.checkIdentifier(node)

      // A literal has a literal type only where one is expected: `filter = "all"`.
      case 'NumberLiteral':
        return expectsLiteral(expected) ? literal(node.value) : NUMBER

      case 'BigIntLiteral':
        return BIGINT

      case 'StringLiteral':
        return expectsLiteral(expected) ? literal(node.value) : STRING

      // A RegExp of lib.es5.d.ts; the playground, which has no lib files, does not know its members.
      case 'RegExpLiteral':
        return this.options.library?.type('RegExp') ?? ANY

      case 'TemplateLiteral':
        for (const expression of node.expressions) this.checkValue(expression)

        return STRING

      case 'BooleanLiteral':
        return expectsLiteral(expected) ? literal(node.value) : BOOL

      case 'NullLiteral':
        return NULL

      case 'ThisExpression':
        return this.thisType(node)

      case 'SuperExpression':
        return this.superType(node)

      case 'ArrayLiteral':
        return this.checkArrayLiteral(node, expected)

      case 'ObjectLiteral':
        return this.checkObjectLiteral(node, expected)

      case 'FuncExpression':
        return this.checkFuncExpression(node)

      case 'ArrowFunction':
        return this.checkArrowFunction(node, expected)

      case 'UnaryExpression':
        return this.checkUnary(node)

      case 'BinaryExpression':
        return this.checkBinary(node, expected)

      case 'ConditionalExpression':
        return this.checkConditional(node, expected)

      case 'AsExpression':
        return this.checkAs(node)

      case 'GoExpression':
        return this.checkGo(node)

      case 'ChanExpression':
        return this.checkChan(node)

      case 'StreamChanExpression':
        return this.checkStreamChan(node)

      case 'QueueExpression':
        return this.checkQueue(node)

      case 'TopicExpression':
        return this.checkTopic(node)

      case 'DecodeExpression':
        return this.checkDecode(node)

      case 'TryExpression':
        return this.checkTryExpression(node)

      case 'ConversionExpression':
        return this.checkConversion(node)

      case 'MakeExpression':
        return this.checkMake(node)

      case 'StructExpression':
        return this.checkAnonymousStruct(node)

      case 'NewExpression':
        return this.checkNew(node, expected)

      case 'ElementExpression':
        return this.checkElement(node)

      // `user!`: taken not to be null, as in TypeScript.
      case 'NonNullExpression':
        return nonNull(this.checkExpression(node.expression, expected))

      case 'TaggedTemplateExpression':
        return this.checkTaggedTemplate(node)

      // `for i in 0..n` loops over numbers, as over an array of them.
      case 'RangeExpression':
        this.expectAssignable(this.checkValue(node.from, NUMBER), NUMBER, node.from)
        this.expectAssignable(this.checkValue(node.to, NUMBER), NUMBER, node.to)

        return arrayOf(NUMBER)

      case 'DecoratorMember':
        return this.checkDecoratorMember(node)

      case 'MemberExpression':
      case 'IndexExpression':
      case 'CallExpression': {
        const [type, shortCircuits] = this.checkChain(node, expected)

        return shortCircuits && type.kind !== 'tuple' && type.kind !== 'void'
          ? nullable(type)
          : type
      }
    }
  }

  protected checkIdentifier(node: ast.Identifier): Type {
    if (node.name === '_') {
      this.error('"_" cannot be used as a value', node)

      return UNKNOWN
    }

    const binding = this.lookupValue(node.name)

    if (!binding) {
      const member = this.implicitMember(node)

      if (member) return this.checkValue(member)
      this.error(
        this.lookupType(node.name)
          ? `"${node.name}" is a type, not a value`
          : node.name === 'make'
            ? 'make takes the type of a typed array first, e.g. make(float64[], n)'
            : node.name === 'decode'
              ? 'decode takes the type first, e.g. decode<User>(body)'
              : `"${node.name}" is not defined`,
        node,
      )

      return UNKNOWN
    }

    // A component as a value: a tag can take it from there, `<section.content />`.
    if (binding.component) return this.componentValue(binding.component)

    const initializerError = this.initializerError(binding)

    if (initializerError !== null) {
      this.error(initializerError, node)

      return UNKNOWN
    }

    // The field of a class is set when an instance is made, after the constants of the module.
    if (binding.type === null && binding.early && this.cls) return binding.early
    if (binding.type === null) {
      this.error(`"${node.name}" is used before its declaration`, node)

      return UNKNOWN
    }

    this.checkedTypes.read(node, binding)

    return this.flow.get(placeOf(binding)) ?? binding.type
  }

  protected thisType(node: ast.NodeBase): Type {
    if (!this.cls) {
      this.error('"this" can only be used inside a class', node)

      return UNKNOWN
    }

    return this.cls.isStatic ? this.cls.info.value : this.cls.info.instance
  }

  /** `super.method()`: the members of the base class. */
  protected superType(node: ast.NodeBase): Type {
    const info = this.cls?.info

    if (!info) {
      this.error('"super" can only be used inside a class', node)

      return UNKNOWN
    }

    if (info.superClass)
      return this.cls?.isStatic ? info.superClass.value : info.superClass.instance
    if (hasUntypedBase(info)) return ANY
    this.error(`class "${info.name}" has no base class`, node)

    return UNKNOWN
  }

  protected checkObjectLiteral(node: ast.ObjectLiteral, expected: Type | null): Type {
    let target = expected ? nonNull(expected) : null
    // The objects of a union that no tag chooses from: fields take what they share from them.
    let union: readonly Type[] | null = null

    // `?(ScrollIntoViewOptions | bool)`: an object literal can only be the object type in it, or
    // the one that its tag chooses, `{ kind: "pickup" }` of `Pickup | Courier`.
    if (target?.kind === 'union') {
      const objects = target.types.filter((type) => type.kind === 'object' || type.kind === 'class')

      const candidates = objects.length === 1 ? objects : this.taggedMembers(node, objects, target)

      target = candidates === null ? UNKNOWN : candidates.length === 1 ? candidates[0]! : null
      if (target === null) union = candidates
    }

    const index = target?.kind === 'object' ? target.index : undefined
    const targetMembers =
      target?.kind === 'object'
        ? target.members
        : target?.kind === 'class'
          ? instanceMembers(target.info)
          : null
    const members = new Map<string, Member>()
    const written = new Set<string>()
    // A tag of no member is reported once, not again where the literal is used.
    let untyped = target?.kind === 'unknown'

    for (const property of node.properties) {
      if (property.kind === 'SpreadElement') {
        const spread = this.checkValue(property.argument)

        if (spread.kind === 'object') {
          for (const [name, member] of spread.members) members.set(name, member)
        } else if (spread.kind === 'class') {
          for (const [name, member] of instanceMembers(spread.info)) {
            if (member.visibility === 'public' && !member.method) members.set(name, member)
          }
        } else if (spread.kind === 'any' || spread.kind === 'unknown') {
          untyped = true
        } else {
          this.error(`cannot spread ${typeToString(spread)} into an object`, property.argument)
        }

        continue
      }

      const name = property.key.kind === 'Identifier' ? property.key.name : property.key.value

      // Fields may override those of a spread object, but not each other.
      if (written.has(name)) this.error(`duplicate field "${name}"`, property.key)
      written.add(name)

      const expectedMember =
        targetMembers?.get(name) ??
        (index && { type: index, method: false, visibility: 'public', owner: null })

      // A field that the expected type does not have is most likely a typo.
      if (targetMembers && !expectedMember && target) {
        this.error(`${typeToString(target)} has no field "${name}"`, property.key)
      }

      const context =
        expectedMember?.type ?? (union && this.commonField(union, name, property.value))
      // In JS `this` of a method is the object, not the class around it: it is not used.
      let type = property.method
        ? this.withClass(null, () => this.checkValue(property.value, context))
        : this.checkValue(property.value, context)

      if (expectedMember) {
        // Reported at the field; the literal then counts as having the expected field type.
        this.expectAssignable(type, expectedMember.type, property.value, ` for field "${name}"`)
        type = expectedMember.type
      }

      members.set(name, { type, method: false, visibility: 'public', owner: null })
    }

    return untyped ? ANY : { kind: 'object', name: null, members, call: null }
  }

  /**
   * `value as Type`: the types must be related, one assignable to the other, as in TypeScript:
   * `element as HTMLInputElement`, `JSON.parse(text) as Config`, but not `count as string`.
   */
  private checkAs(node: ast.AsExpression): Type {
    const target = this.resolveType(node.type)
    const source = this.checkValue(node.expression, target)
    const related =
      isAssignable(source, target) ||
      ((source.kind !== 'literal' || target.kind !== 'number' || !target.integer) &&
        isAssignable(target, source))

    if (!isUntyped(source) && !isUntyped(target) && !related) {
      this.error(
        `cannot use ${typeToString(source)} as ${typeToString(target)}, even with "as": the types are not related`,
        node,
      )
    }

    return target
  }
}
