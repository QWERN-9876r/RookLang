# Rook for VS Code

**English** · [Русский](README.ru.md)

Support for Rook, a language with the semantics of JavaScript, its own syntax and static
types, in `.rk` files: highlighting, errors as you type, completion and imports.

## Errors, completion and imports

The extension starts a language server with the Rook compiler. While you type, it underlines
the errors and warnings that `rook build` would print, and it completes:

- names in scope: variables, parameters, functions, classes, components, globals such as `document`,
  and keywords;
- members after `.` and `?.`, with their types: of classes (private ones only inside the class),
  interfaces, objects, strings, arrays and the DOM;
- DOM event names in calls such as `window.addEventListener("…")` and
  `window.removeEventListener("…")`, with the event type for each name;
- types where a type is written: `let user Us|`;
- tags and components in markup, `<Ca|`, and the properties of a component or the attributes and
  events of an element, `<input on|`;
- decorators after `@`, `needs` and `includes`, and public members after `@decorator.`;
- names that other `.rk` files of the package export: functions, classes, constants, types and
  components and decorators. The path of the file is shown next to the name, and choosing it adds the import:
  into `import { ... }` of that file if the module has one, else on a new line after the last
  import.

For `comptime dec`, the editor suggests types from `rooklang/compiler`, compiler
API methods and applicable decorators after `@`. In custom markup such as
`@pixijs`, tag, property and event suggestions come from the component schema.
Hover over a decorator, tag or attribute to see its type. `F12` opens the
decorator declaration, including one in a package.

In `import { ... } from` and `export { ... } from`, completion offers names from the selected
module. In the path string it offers files and directories with `index.rk`. Auto-import writes
`./ui` for `ui/index.rk`.

A name that is not defined (`"formatDate" is not defined`, `unknown type "User"`, `unknown component
<Card>`, `unknown decorator @visible`) gets a quick fix (`Cmd+.`) that imports it from each file of
the package that exports it.

For a mismatched closing tag, Problems links to the opening tag and the quick fix corrects the
closing tag. Quick fixes also replace `===` and `!==` with Rook's strict `==` and `!=`.

## Types and definitions

Use Outline or Go to Symbol in Editor to jump to declarations in the current file. Expand classes,
interfaces, components and decorators to see their members.

Hover over a name to see its type at that point, including narrowing after a check. Use Go to
Definition (`F12`) for local names, types, class members, components and decorators. For imported
names, VS Code follows relative and aliased `.rk` imports and re-exports to the declaration in
the saved source file.

Use Find All References and Rename Symbol in Rook sources across the workspace.
Signature help shows the function signature and highlights the current parameter.
Format Document applies the same style as `rook fmt`.

The types of the standard library and the DOM come from TypeScript's lib files, which the extension
carries. The package of a file is the directory of its nearest `package.json`, without `node_modules`,
`dist`, `build`, `out`, `coverage` and folders whose names start with a dot. Imports of other `.rk` files and of packages with types are checked as in `rook build`.
Markup and components are errors unless the nearest `package.json` turns them on with
`"rook": { "markup": true }`, as for `rook build`.

## Highlighting

It highlights:

- keywords, the declarations `func`, `comp`, `class`, `interface`, `type`, `state` and `mount`;
- Rook types: `number`, `Todo[]`, `?User`, names of classes and interfaces;
- strings, template strings with `${...}`, numbers, comments;
- markup: tags, components, attributes, `on*`, `bind:value`, expressions in `{...}`, and `if`,
  `for` and `switch` inside it.

The extension also sets up comments (`Cmd+/`), closing brackets and quotes, and a 4-space indent.

## Installation

Search for "Rook Language" in the Extensions view of VS Code, or install it from the
[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=Qwern9876r.rooklang).
VSCodium, Cursor and other editors that use [Open VSX](https://open-vsx.org/extension/Qwern9876r/rooklang)
find it there. From the command line:

```sh
code --install-extension Qwern9876r.rooklang
```

The extension carries its own copy of the compiler, so it needs nothing else. To build and run
`.rk` files, install the compiler too: `npm install --save-dev rooklang`.

## Which compiler checks the files

If `rooklang` is installed in the project, the extension checks a file with that version: the one
in the nearest `node_modules/rooklang` up from the file, as Node would find it. So the editor shows
the errors of the same version that `rook build` runs, and a new version is used as soon as it is
installed, without reloading the window. Without an installed `rooklang`, the extension uses its
own copy.

The status bar shows which compiler checked the file being edited: `Rook 1.0.0` for the installed
one, `Rook (built-in)` for the copy of the extension; its tooltip says where it is. The output
panel "Rook" says which version was loaded, or why it could not be, in which case the extension
uses its own copy.

The installed version may be older than the copy of the extension, which is that of the
extension (1.0.0 in the extension 1.0.0). Then newer syntax shows as errors, as `rook build` would
give them: the status bar marks the version with a warning, and the extension offers once to
install its version in the project. "Update" runs `npm install rooklang@1.0.0` in a task, or
`bun add`, `pnpm add` or `yarn add` when the project has their lock file, and checks the files
again with the new version; "Don't Show Again" stops asking until either version changes.

Loading the installed compiler runs code of the project, so in a workspace that VS Code does not
trust (Restricted Mode) the extension uses its own copy; it switches once you trust the
workspace.

## Limitations

As with `rook build`, a file with a syntax error shows only its syntax errors: the types are
checked once it parses. A file sees the other `.rk` files it imports as they are saved on disk.

The highlighting is a TextMate grammar: it looks at the text of a line, not at a syntax tree. So:

- `<` is taken as the start of markup if there is no value before it (a name, `)` or `]`) and a tag
  name right after it. `a < b` and `i<n` are comparisons, and `return <div>` is markup;
- types are recognized by their look: the built-in ones (`number`, `string`…) and names with a
  capital letter. Your own types with a lowercase letter (`type id = number`) are highlighted as
  ordinary names.
