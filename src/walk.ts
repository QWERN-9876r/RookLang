import type * as ast from './ast.ts';
import { forEachTypeChild } from './walk-types.ts';

/** Calls `visit` for each direct child of `node`, in source order. */
export function forEachChild(node: ast.Node, visit: (child: ast.Node) => void): void {
  const each = (nodes: readonly ast.Node[]) => {
    for (const child of nodes) visit(child);
  };
  const optional = (child: ast.Node | null) => {
    if (child) visit(child);
  };

  switch (node.kind) {
    case 'Program':
    case 'BlockStatement':
      each(node.body);
      break;

    case 'ExportFromDeclaration':
      if (node.specifiers) each(node.specifiers);
      visit(node.source);
      break;

    case 'ImportDeclaration':
      optional(node.defaultImport);
      optional(node.namespaceImport);
      each(node.namedImports);
      visit(node.source);
      break;

    case 'ImportSpecifier':
      visit(node.imported);
      if (node.local !== node.imported) visit(node.local);
      break;

    case 'FuncDeclaration':
    case 'MethodDeclaration':
      visit(node.name);
      each(node.params);
      each(node.results);
      optional(node.body);
      break;

    case 'Parameter':
      visit(node.name);
      optional(node.type);
      optional(node.defaultValue);
      break;

    case 'StoreDeclaration':
    case 'HookDeclaration':
      visit(node.name);
      each(node.params);
      visit(node.body);
      break;

    case 'ComponentDeclaration':
      visit(node.name);
      each(node.decorators);
      each(node.params);
      if (node.result) visit(node.result);
      visit(node.body);
      break;

    case 'DecoratorDeclaration':
      // The names after `needs` are other decorators', not values in scope.
      visit(node.name);
      each(node.params);
      each(node.includes);
      visit(node.body);
      break;

    case 'DecoratorUse':
      // The name is the decorator's, not a value in scope.
      each(node.arguments);
      break;

    case 'VariableDeclaration':
      each(node.names);
      optional(node.type);
      each(node.values);
      optional(node.body);
      break;

    case 'ClassDeclaration':
      visit(node.name);
      optional(node.superClass);
      each(node.implements);
      each(node.members);
      break;

    case 'FieldDeclaration':
      visit(node.name);
      optional(node.type);
      optional(node.value);
      break;

    case 'ConstructorDeclaration':
      each(node.params);
      visit(node.body);
      break;

    case 'InterfaceDeclaration':
      visit(node.name);
      each(node.members);
      break;

    case 'TypeAliasDeclaration':
      visit(node.name);
      visit(node.type);
      break;

    case 'ExpressionStatement':
      visit(node.expression);
      break;

    case 'AssignmentStatement':
      each(node.targets);
      each(node.values);
      break;

    case 'IncDecStatement':
    case 'DeleteStatement':
      visit(node.target);
      break;

    case 'SendStatement':
      visit(node.channel);
      visit(node.value);
      break;

    case 'ChanExpression':
      visit(node.element);
      optional(node.size);
      break;

    case 'StreamChanExpression':
      visit(node.stream);
      optional(node.size);
      break;

    case 'QueueExpression':
      visit(node.element);
      optional(node.items);
      break;

    case 'TopicExpression':
      visit(node.element);
      visit(node.name);
      break;

    case 'MakeExpression':
      visit(node.type);
      optional(node.length);
      break;

    case 'ConversionExpression':
    case 'DecodeExpression':
      visit(node.type);
      visit(node.argument);
      break;

    case 'ReturnStatement':
      each(node.values);
      break;

    case 'IfStatement':
      optional(node.init);
      visit(node.condition);
      visit(node.consequent);
      optional(node.alternate);
      break;

    case 'ForStatement':
      optional(node.init);
      optional(node.condition);
      optional(node.update);
      visit(node.body);
      break;

    case 'ForInStatement':
      optional(node.key);
      visit(node.value);
      visit(node.iterable);
      optional(node.withKey ?? null);
      visit(node.body);
      break;

    case 'SwitchStatement':
      optional(node.init);
      optional(node.discriminant);
      each(node.cases);
      break;

    case 'SwitchCase':
      each(node.tests);
      each(node.body);
      break;

    case 'SelectStatement':
      each(node.cases);
      break;

    case 'SelectCase':
      each(node.names);
      optional(node.operation);
      each(node.body);
      break;

    case 'ThrowStatement':
      visit(node.argument);
      break;

    case 'TryStatement':
      visit(node.block);
      optional(node.handler);
      optional(node.finalizer);
      break;

    case 'CatchClause':
      optional(node.param);
      visit(node.body);
      break;

    case 'DeferStatement':
    case 'MountStatement':
    case 'EffectStatement':
      visit(node.body);
      break;

    case 'StyleStatement':
      each(node.parts);
      break;

    case 'NonNullExpression':
      visit(node.expression);
      break;

    case 'TaggedTemplateExpression':
      visit(node.tag);
      visit(node.quasi);
      break;

    case 'RangeExpression':
      visit(node.from);
      visit(node.to);
      break;

    case 'TemplateLiteral':
      node.quasis.forEach((quasi, i) => {
        visit(quasi);
        optional(node.expressions[i] ?? null);
      });
      break;

    case 'ArrayLiteral':
      each(node.elements);
      break;

    case 'ObjectLiteral':
      each(node.properties);
      break;

    case 'Property':
      visit(node.key);
      visit(node.value);
      break;

    case 'SpreadElement':
      visit(node.argument);
      break;

    case 'FuncExpression':
      each(node.params);
      each(node.results);
      visit(node.body);
      break;

    case 'ArrowFunction':
      each(node.params);
      visit(node.body);
      break;

    case 'UnaryExpression':
    case 'TryExpression':
      visit(node.argument);
      break;

    case 'GoExpression':
      visit(node.call);
      break;

    case 'BinaryExpression':
      visit(node.left);
      visit(node.right);
      break;

    case 'AsExpression':
      visit(node.expression);
      visit(node.type);
      break;

    case 'ConditionalExpression':
      visit(node.test);
      visit(node.consequent);
      visit(node.alternate);
      break;

    case 'CallExpression':
      visit(node.callee);
      if (node.typeArgs) each(node.typeArgs);
      each(node.arguments);
      break;

    case 'NewExpression':
      visit(node.callee);
      each(node.arguments);
      break;

    case 'MemberExpression':
      visit(node.object);
      visit(node.property);
      break;

    case 'IndexExpression':
      visit(node.object);
      visit(node.index);
      break;

    case 'ElementExpression':
      optional(node.tag);
      optional(node.value);
      each(node.attributes);
      each(node.children);
      break;

    case 'JsxExpressionContainer':
      visit(node.expression);
      break;

    case 'JsxStatementContainer':
      visit(node.statement);
      break;

    case 'JsxElementStatement':
      visit(node.element);
      break;

    case 'JsxAttribute':
      visit(node.name);
      optional(node.value);
      break;

    case 'JsxSpreadAttribute':
      visit(node.argument);
      break;

    case 'EventHandler':
      each(node.body);
      break;

    case 'TypeReference':
    case 'TypeParameter':
    case 'ArrayType':
    case 'ChanType':
    case 'QueueType':
    case 'TopicType':
    case 'NullableType':
    case 'FuncType':
    case 'ComponentType':
    case 'ObjectType':
    case 'UnionType':
    case 'LiteralType':
    case 'PropertySignature':
    case 'IndexSignature':
    case 'MethodSignature':
      forEachTypeChild(node, visit);
      break;

    // Its names belong to the decorator, not to any scope.
    case 'DecoratorMember':
      break;

    case 'BreakStatement':
    case 'ContinueStatement':
    case 'JsxText':
    case 'CssText':
    case 'Identifier':
    case 'NumberLiteral':
    case 'BigIntLiteral':
    case 'StringLiteral':
    case 'RegExpLiteral':
    case 'TemplateElement':
    case 'BooleanLiteral':
    case 'NullLiteral':
    case 'ThisExpression':
    case 'SuperExpression':
      break;
  }
}
