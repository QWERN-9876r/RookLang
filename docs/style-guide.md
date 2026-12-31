# Rook style guide

**English** · [Русский](style-guide.ru.md)

Follow these conventions when writing or editing `.rk` source files. For valid syntax and program
behavior, consult the [Rook language specification](spec.md).

For decisions about component boundaries, state ownership, and lifecycle, see
[Working with Rook](best-practices.md).

## Formatting tools

`rook fmt` formats `.rk` files in place. Pass `--check` to report files that need formatting without
writing changes.

```sh
npx rook fmt src
npx rook fmt --check src
```

The built-in formatter uses four spaces for indentation. The `rooklang/prettier` plugin uses
Prettier’s `tabWidth` and `useTabs` options. Prettier defaults to two spaces, so the two commands can
produce different indentation. [Formatter implementation](../src/language-service/format.ts) ·
[Prettier plugin implementation](../src/prettier.ts)

`rook fmt --check` verifies the formatter’s whitespace and indentation rules, including the space
in `if !ready` and `return [1]`. Expanding single-line blocks, removing trailing commas, and
wrapping long lines are manual style choices.

## Formatting

- **Indentation.** Each project chooses its indentation style and width.
- **Quotes.** Use single quotes for string literals in code (`const label = 'Save'`) and double
  quotes for literal attribute values in markup (`title="Save"`).
- **Line length.** Aim to keep lines within 100 characters.
- **Trailing commas.** Omit the comma after the last item in a multiline list.

  ```go
  const stages = [
      'queued',
      'running',
      'complete'
  ]
  ```

- **Blocks.** Write blocks across multiple lines, including blocks with a single statement.

  ```go
  func double(n number) number {
      return n * 2
  }
  ```

- **Statements and semicolons.** Put one statement on each line. Use semicolons where the syntax
  requires them, including three-part `for` headers and `if` or `switch` headers with initializers.
  [Lexical structure](spec.md#1-lexical-structure)

  ```go
  func sumBelow(limit number) number {
      let total = 0
      for let i = 0; i < limit; i++ {
          total += i
      }
      return total
  }
  ```

## Names

- **Constants.** Use `UPPER_SNAKE_CASE` for fixed settings and lookup tables, such as `MAX_RETRIES`.
  Use `camelCase` for ordinary computed values, such as `response`.
- **Identifiers and files.** Use `camelCase` for functions, methods, parameters, and variables,
  `PascalCase` for types and components, and `kebab-case` for filenames. For example,
  `loadResults`, `SearchResult`, and `SearchDialog` in `search-dialog.rk`.

## Types

- Omit a variable’s type annotation when Rook infers the intended type. Add one when the
  initializer needs type context or the variable needs a different type, as in
  `let names string[] = []`. [Type inference](spec.md#type-inference)
- Avoid `any`, especially in documentation examples and in the documentation site’s code. Use
  `unknown` for external data whose type has yet to be verified, then narrow or validate it before use.

## Compile-time evaluation

Use `comptime` when the inputs are fixed and the result saves repeated work. For example, a
board with eight files can look up a piece’s horizontal offset on each frame. The compiler
writes `[0, 64, 128, 192, 256, 320, 384, 448]` into JavaScript. The selected file still depends
on the player’s move.

```go
func offset(file number) number {
    return file * 64
}

const OFFSETS = comptime {
    let values number[] = []
    for let file = 0; file < 8; file++ {
        values.push(offset(file))
    }
    return values
}
```

- Use a `comptime` block for a single calculation. Keep temporary arrays inside it and give the
  result a name that describes its use.
- Prefer an ordinary function such as `offset` when runtime callers can use it too. Choose
  `comptime func` when every call must have known inputs. Keep value helpers in the same module.
- Check the generated JavaScript before expanding a large table. Compare its size with the cost
  of computing the values once in the browser.
- Use `quote` for typed code generation. Splice a fragment with `$name` or compute it with
  `${expression}`. Each insertion repeats the expression. Bind a call to a local variable in the
  generated code if it must run once.
- Use `comptime dec` for a rule shared by several declarations, such as registering custom tags.
  Keep browser events and changing values in the generated code or in the component.

<!-- end of published reference -->

## Open decisions

- **Imports and exports.** Group imports into built-in modules, packages, and local files, or leave
  their order to the module author. Decide whether to place the public API together or keep each
  export near the code it uses. [Modules](spec.md#10-modules)

### Declarations and language idioms

- **Parameters of the same type.** Choose whether to group adjacent parameters, repeat their type
  for easier reordering, or group only those that form a pair such as coordinates.
  [Functions](spec.md#4-functions)

```go
func area(width, height number) number {
    return width * height
}
```

```go
func area(width number, height number) number {
    return width * height
}
```

- **Errors and control flow.** Choose whether the guide should prefer early returns for `(T, error)`
  and nullable values or show both early returns and branches that handle the successful case.
  [A value or an error](spec.md#a-value-or-an-error) · [Null safety](spec.md#null-and-null-safety)

### Components and reactivity

- **Markup.** For tags that span several lines, choose one attribute per line or allow related
  attributes to share a line.
- **Handlers.** Allow small updates inline, such as `onClick={count++}`, and name handlers with
  several steps, or name all handlers. [Components](spec.md#components)
- **Reactive logic.** Decide whether to group state, derived values, and handlers before the
  returned markup. A component’s body runs once on creation. A condition inside returned markup
  can update when its state changes. [Components](spec.md#components)
