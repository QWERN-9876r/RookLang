# Rook — 1.0 specification

**English** · [Русский](spec.ru.md)

Rook is a language with the semantics of JavaScript, its own syntax and static types. Its
main feature is goroutines: `go f(x)` runs a function as a goroutine, on another processor, and
channels and `select` connect goroutines (section 5). It compiles to readable JavaScript
(ES modules), and the types are erased at compile time.

## Compatibility in 1.x

Rook follows [Semantic Versioning](https://semver.org/). A 1.x minor release can add
backward-compatible features. A patch release can fix bugs. Changes that break the public contract
require a new major version. See the [changelog](../CHANGELOG.md#upgrading-from-080) for the move
from 0.8.0.

- **Language.** The syntax and behavior in this specification and the [browser component design](#components)
  are stable where they describe implemented features and carry no experimental label. This
  includes `struct` values, [sharing structures across threads](#shared-structures-in-goroutines),
  mutexes and `Struct` snapshots. Experimental features can change in 1.x. They include
  [server markup and components](server.md), `rooklang/server` and the strict shared-access check.
- **Tools.** The commands `rook build`, `rook check`, `rook run`, `rook fmt` and `rook init`,
  their documented options and the exit statuses for success and failure are public, except for
  experimental features. Diagnostic wording, formatting, debug dumps from `rook ast` and
  `rook tokens`, and the trace event format can evolve.
- **Package.** The public APIs are the exports and TypeScript signatures of `rooklang`,
  `rooklang/browser`, `rooklang/vite`, `rooklang/bun` and `rooklang/bun/register`, except for
  options specific to experimental features. `RookError` and `Struct` are public exports of
  `rooklang/runtime`. The helpers prefixed with `$$` and the entry point
  `rooklang/runtime/flatbuffers` are compiler implementation details.
- **Build output.** Keep the compiler and runtime on the same package version and rebuild all
  Rook modules, including generated workers and declarations, when upgrading. The emitted
  JavaScript, generated `.fbs` schemas, the layout of shared memory and the worker protocol are
  implementation details and can change between releases.

## Principles

1. **JS semantics.** The same values, objects, classes, closures, modules and standard library
   (`console`, `Math`, `JSON`, methods of arrays and strings).
2. **Rook syntax:** `func`, the type after the name, multiple results,
   `defer`, zero values, conditions without parentheses, a single `for` loop, `switch` without
   `break`, no semicolons.
3. **Concurrency.** `go f(x)` runs a function as a goroutine, on another processor, and
   channels and `select` pass values between goroutines. The compiler checks that what goes
   between threads can be copied.
4. **Static types with null safety.** The compiler finds type errors; `null` can only be assigned
   to a type that explicitly allows it. JS code has no types.
5. **Compatibility with JS.** Rook can import any JS module, and a compiled module can be
   used from JS.

## 1. Lexical structure

### Comments

`// to the end of the line` and `/* block */`.

The compiler copies code comments to JavaScript near the statements they describe. Comments
inside expressions or attached to erased declarations may move to a nearby generated line.
File headers also appear in worker modules, along with comments on the declarations they copy.

### Semicolons

They are written only to separate several statements on one line. Otherwise the lexer inserts them
automatically: at the end of a line if its last token is

- an identifier or a literal (a number, a string, `true`, `false`, `null`);
- `this`, `return`, `break` or `continue`;
- `++`, `--`, `)`, `]`, `}`.

Hence:

- the opening `{` is on the same line as `if`, `for`, `func`, `class`;
- when a long expression is split, the binary operator stays at the end of the line;
- no semicolon is needed before `}`: `if ok { return x }`.

No semicolon is inserted if the next line starts

- with `.` or `?.`, so the familiar chains of calls work;
- with `?` or `:`, so a conditional expression can be split before its operators;
- with a closing `)`, `]` or `}`, so a comma after the last item of a multi-line list is optional.

A line may end with `>` too: after the type arguments of a declaration, `votes Map<string, number>`,
the line break ends it, while `a >` with a value on the next line goes on, as other operators do.
A line that ends with `x!` (see "null and null safety") ends there too.

```go
const names = users
    .filter(u => u.active)
    .map(u => u.name)

const point = {
    x: 1,
    y: 2
}

const label = count == 0
    ? "empty"
    : `${count} items`
```

### Literals

- Numbers as in JS: `42`, `3.14`, `1e3`, `0xff`, `1_000_000`; a bigint ends with `n`: `10n`,
  `0xffn`.
- Strings: `"..."`, `'...'` and template strings `` `Hello, ${name}` ``.
- `true`, `false`, `null`.
- Regular expressions as in JS: `/ab+c/gi`, a `RegExp`. Where a value cannot end, `/` starts one,
  and after a value it divides: `a / b / c`. The compiler checks the pattern and the flags, as JS
  does when the module loads, so `/(/` is a compile error.
- Arrays `[1, 2, ...rest]` and objects `{ name: "Ann", age, "content-type": t, ...defaults }`
  (the shorthand `age` and spread are as in JS). A method is written in an object as in a class,
  `{ fetch(req Request) Response { ... } }`, with the types of a `func` literal, and is a method in
  JS. Its `this` would be the object, not the class around it, so it cannot be used there.
- A tagged template, `` sql`select * from users where id = ${id}` ``, calls the function before it
  with the strings, a `TemplateStringsArray`, and the values, as in JS: the values are checked as
  the arguments after the strings, `func sql(parts TemplateStringsArray, ...values any[])`. The tag
  is on the same line as the template.

### Keywords

```
func  comp  return  let  const  interface  class  extends  new  this  super
if  else  for  in  break  continue  switch  case  default  defer
try  catch  finally  throw  import  export  async  await  go  chan
null  true  false  typeof  instanceof
```

Inside a class declaration `static`, `private`, `protected`, `public`, `readonly`, `abstract` and
`implements` are keywords too, and so are `get` and `set` before the name of a method; at the
start of a statement before a name `type` declares a type, `type Id string`, and elsewhere it is a
name, `const type = blob.type`; before
`class` so are `data` and `abstract`, in `import` and `export` so is `from`, at the start of a statement in a component's body
`state`, `derived`, `ref`, `style`, `mount` and `effect`, at the start of a top-level declaration `dec`, after its
parameters `needs` and `includes`, in a decorator's body `public`, before `{` at the start of a statement
`select`, and `queue` in a type before the type of its values and before the `<` that makes a
queue. Elsewhere they are ordinary names. Decorators are written before `comp`: `@html-tag` (see
"Web components") and those declared with `dec` (see "Decorators").

After `.` and in object keys, keywords can be used as ordinary names: `xs.map(f)`, `event.type`,
`{ default: 1 }`.

Predeclared identifiers (not keywords, they can be redeclared): the types `number`, `string`,
`bool`, `any`, `error`, `void`, `never` and the functions `error()`, `close()` (of channels) and the others of
goroutines and channels: `transfer()`, `after()`, `tick()`, `cancel()` and `stream()`.

Names that start with `$$` are reserved for generated code (`$$defer`, `$$0`). Names that are valid
in Rook but not in JS (`delete`, `static`, `function`…) get a `$` suffix in the output:
`delete` → `delete$`.

## 2. Variables

```go
let count = 0              // the type is inferred: number
let name string = "Ann"
let total number           // the zero value: 0
const PI = 3.14
let a, b = 1, 2
```

```js
let count = 0
let name = 'Ann'
let total = 0
const PI = 3.14
let a = 1,
  b = 2
```

A `const` cannot be reassigned; the compiler checks that.

Multiple assignment:

```go
a, b = b, a                // → [a, b] = [b, a];
```

The fields of an object go into variables as in JS, one level deep, in `const` and `let`:

```go
const { name, size: bytes, ...rest } = file    // rest has the other fields
const { "content-type": mime } = headers
```

Each variable has the type of its field, and a field that the object does not have is an error. A
method is not taken: without its object it would lose `this`. Arrays are unpacked with several
values instead, `const first, second = pair()`.

### Zero values

A variable or a class field without an initial value gets the zero value of its type:

| Type                        | Zero value                             |
| --------------------------- | -------------------------------------- |
| `number`                    | `0`                                    |
| `bigint`                    | `0n`                                   |
| `string`                    | `""`                                   |
| `bool`                      | `false`                                |
| `T[]`                       | `[]` (a new array each time)           |
| `byte[]`, `float64[]`, ...  | an empty typed array                   |
| `queue T`                   | an empty queue (a new one)             |
| `chan T`, `topic T`         | `Channel.EMPTY`, `Topic.EMPTY`: closed |
| `?T`, `error`, `any`        | `null`                                 |
| classes, interfaces, `func` | none: the value must be given          |

```go
let u User                 // error: User has no zero value
let u ?User                // fine: u == null
```

### A variable in its own initializer

A variable exists from the start of its declaration, as in JS. A function in its initializer runs
after the initializer, so it can use the variable:

```go
const timer = setInterval(() => {
    if done() {
        clearInterval(timer)
    }
}, 1000)

const fact = func(n number) number {
    return n <= 1 ? 1 : n * fact(n - 1)
}
```

The same holds for event handlers in markup: `const close = <button onClick={close.remove()}>`.

The body of such a function is checked once the variable has its type. That works when the type of
the function is known without its body: a `func` literal, an event handler, or a callback whose
parameter types and result come from the call. Otherwise the type of the variable is written:

```go
const fib = (n number) => fib(n - 1)            // error: give "fib" a type
const fib func(number) number = n => n < 2 ? n : fib(n - 1) + fib(n - 2)
```

A use outside of functions reads the variable before it has a value: in JS that is a
`ReferenceError`, here a compile error. In Rook, as in JS, the initializer refers
to the new variable, so the compiler asks for another name:

```go
const x = 1
func f() {
    const x = x + 1    // error: "x" here is the new variable, which has no value yet
}
```

The rule is that of JS because the declaration compiles to the same JS declaration; the compiler
only reports at compile time what would fail at run time.

## 3. Types

| Rook              | Values                                              | In JS               |
| ----------------- | --------------------------------------------------- | ------------------- |
| `number`          | numbers                                             | `number`            |
| `bigint`          | whole numbers of any size, `10n`                    | `bigint`            |
| `byte`            | a number from 0 to 255                              | `number`            |
| `string`          | strings                                             | `string`            |
| `bool`            | `true`, `false`                                     | `boolean`           |
| `any`             | anything, unchecked                                 | —                   |
| `void`            | no value: `Promise<void>`                           | `undefined`         |
| `never`           | no value at all: a function that never ends         | —                   |
| `error`           | an error or `null`                                  | `Error` or `null`   |
| `T[]`             | an array                                            | `Array`             |
| `byte[]`          | bytes                                               | `Uint8Array`        |
| `float64[]`, ...  | numbers of a fixed size                             | `Float64Array`, ... |
| `queue T`         | values in order, taken out at both ends             | `$$deque`           |
| `?T`              | a value of type `T` or `null`                       | a value or `null`   |
| `func(A, B) R`    | a function                                          | a function          |
| `(a A) => R`      | the same function type, written as an arrow         | a function          |
| `comp(a A)`       | a component, which a tag takes from a value         | a function          |
| `A \| B`          | a value of type `A` or of type `B`                  | a value             |
| `"all"`, `42`     | exactly that value                                  | a value             |
| `{ x number }`    | an object with these fields                         | an object           |
| `{ [string]: T }` | an object used as a map: any key, values `T`        | an object           |
| `{ [Keys]: T }`   | an object with a finite set of optional string keys | an object           |
| a class name      | an instance of the class                            | an instance         |
| an interface      | any value with the needed fields and methods        | —                   |

The type goes after the name, without a colon: `x number`, `xs string[]`, `cb func(number) bool`,
`user ?User`.

Typing is **structural**, as in TypeScript: a value fits a type if it has all the needed fields and
methods of the needed types.

- **An array** is written after the type of its elements, as in TypeScript: `string[]`,
  `number[][]`, `Map<string, User>[]`. `[]` belongs to the type just before it, so a type written
  with a word or a sign before it takes `[]` inside: `?string[]` is an array or `null`,
  `func() number[]` gives an array, `queue string[]` holds arrays. An array of such a type puts it in
  parentheses: `(?string)[]` is an array of nullable strings, `(func() number)[]` an array of
  functions, `(string | number)[]` an array of both.
- **A function type as an arrow,** `(paths string[]) => Shape`, is the same as
  `func(string[]) Shape`; the names of the parameters only document them, and `=> void` means no
  result. Parentheses with one type and no arrow still group: `(string | number)[]`.
- **The parameters of a function type** may have names, which only document them; if one
  has a name, all have, so `func(a, b number) number` takes two numbers. The rest of the arguments
  is last, `func(string, ...any[])`.
- **`void`** is the value of a Promise without one, `Promise<void>`, and of a callback whose result
  is not used. As the result of a function it is no result: `close() void` is `close()`. A function
  whose result in a `.d.ts` is `any` or `void | T` may end without `return`, and a parameter that
  takes `void` may be left out at the end, as the `resolve()` of a `Promise<void>`.
- **`never`** is the result of a function that never ends: it throws or exits, as `process.exit`.
  Its body must not reach its end, and the code after a call of it is not reached, so the call
  narrows types as `throw` does (section 12).
- **An object used as a map,** `{ [string]: number }`, has any keys with values of that type; the
  key is `string` or `number`. An object literal or another object fits it if all its fields do.
  `scores["ann"]` and `scores[name]` are a `number`, and `delete scores[name]` removes a key.
- **A finite-key map,** `{ [FigureKind]: Move }`, takes a union of string literals as its key type.
  Only those keys are allowed, but none is required; reading `moves[kind]` gives `?Move`.
- **Dictionaries:** an object with string keys is the map that JS code and JSON
  use, written as a literal, and a `Map<K, V>` of JS, typed from its lib, takes keys of any type.
  A third map with its own syntax would only have to be converted to them.

### bigint

```go
let big = 2n ** 64n           // 18446744073709551616n
let zero bigint               // 0n
const third = big / 3n        // the fraction is dropped
const n = Number(big) + 0.5   // a number again
```

`bigint` holds whole numbers of any size, as in JS. A literal ends with `n`: `10n`, `0xffn`,
`1_000n`; it has no fraction or exponent. The zero value is `0n`.

- **It does not mix with numbers** in arithmetic: `big + 1` is an error, since JS throws a
  TypeError there. One of them is converted: `big + 1n`, `BigInt(n)`, `Number(b)`.
- **Comparisons:** `<`, `>`, `<=` and `>=` work between a bigint and a number, as in JS. `==`
  between them is an error: it compiles to `===`, which is always `false` for the two.
- `-b`, `~b`, `b++` and the bit operators work; `+b` and `>>>` are errors, as JS throws there.
- `typeof b` is `"bigint"` and narrows a `number | bigint`. A bigint goes into markup as text and
  to a goroutine as a copy; `JSON.stringify` cannot write one (JS throws).

### byte[]

```go
let header byte[] = [0x89, 0x50, 0x4e, 0x47]
let empty byte[]
const bytes = byte[]("rook")
const text = string(bytes)
```

```js
let header = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
let empty = new Uint8Array()
const bytes = new TextEncoder().encode('rook')
const text = new TextDecoder().decode(bytes)
```

`byte[]` is a `Uint8Array`, and `byte` is a `number` from 0 to 255 (the
range is not checked, as for other numbers). `data[i]` reads and writes a `byte`, and the methods
are those of `Uint8Array`: `subarray`, `slice`, `set`, and no `push`, since its length is fixed.

- **A list of numbers** where a `byte[]` is expected becomes one; the zero value is an empty
  `Uint8Array`.
- **Text and bytes** convert in UTF-8: `byte[]("text")` and `string(bytes)`. They are
  the only conversions written with a type: `string(65)` is an error (in Go it would be `"A"`), and
  other values use `String(x)` or a template string. A program that declares a type `byte` or a
  value `string` uses its own.
- A `byte[]` goes to a goroutine as a copy, or without one with `transfer(data)`.

### Typed arrays

```go
const samples = make(float32[], 4)
let weights float64[] = [0.25, 0.5, 0.25]
let ids uint32[]
const counts = make(int64[], 8)
const field = make(float64[], 1_000_000, shared)
```

```js
const samples = new Float32Array(4)
let weights = new Float64Array([0.25, 0.5, 0.25])
let ids = new Uint32Array()
const counts = new BigInt64Array(8)
const field = new Float64Array($$shared(8 * 1_000_000))
```

The typed arrays of JS are written as arrays of numeric types, as `byte[]` is: their lengths are fixed, and
their elements are numbers of a fixed size, stored in a buffer without boxes.

| Rook        | JS               | Elements                     |
| ----------- | ---------------- | ---------------------------- |
| `int8[]`    | `Int8Array`      | `number`, from -128 to 127   |
| `uint8[]`   | `Uint8Array`     | `number`, the same as `byte` |
| `int16[]`   | `Int16Array`     | `number`                     |
| `uint16[]`  | `Uint16Array`    | `number`                     |
| `int32[]`   | `Int32Array`     | `number`                     |
| `uint32[]`  | `Uint32Array`    | `number`                     |
| `float32[]` | `Float32Array`   | `number`                     |
| `float64[]` | `Float64Array`   | `number`                     |
| `int64[]`   | `BigInt64Array`  | `bigint`                     |
| `uint64[]`  | `BigUint64Array` | `bigint`                     |

- **The element types** are other names of `number`, and of `bigint` for `int64` and `uint64`, as
  `byte` is: `const x float64 = data[0]`. The ranges are not checked, as for other numbers; a
  value is converted to the element when it is stored, as in JS. `uint8[]` is `byte[]`.
- **The JS names are the same types:** a `Float64Array` of a library goes where a `float64[]` is
  expected. `Uint8ClampedArray`, whose values stop at 0 and 255 (the pixels of a canvas), keeps its own
  name.
- **`make(float64[], n)`** makes a typed array of `n` zeros. A length is
  only for typed arrays: a list, `number[]`, starts empty and grows. `make(float64[])` is an empty
  one, as `make` of any type is its value ("make" below).
- **`make(float64[], n, shared)`** puts it on a `SharedArrayBuffer`, which the workers of
  `go for` write into without copies. A page has one only with cross-origin isolation (the
  headers `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy:
require-corp`); elsewhere `make` throws an error that says so. Node always has it.
- **A list** where a typed array is expected becomes one, as for `byte[]`; the zero value is an
  empty one. The methods are those of the typed arrays: `subarray`, `slice`, `set`, `fill`, and no
  `push`.
- A program that declares a type `float64` or another of these names uses its own: `float64[]`
  is then an array of it.
- The JavaScript constructor overloads preserve the buffer type. `new Float32Array([0, 1]).buffer`
  has type `ArrayBuffer`, while `new Float32Array(shared).buffer` has type `SharedArrayBuffer`
  when `shared` has that type. Both views can be passed to WebGL `bufferData`.

### Queues

> **Experimental:** may change between releases; see the status at the top.

```go
const jobs = queue<string>(["build", "test"])
jobs.push("deploy")              // at the end
jobs.unshift("lint")             // at the start
const next = jobs.shift()        // ?string, "lint"
const last = jobs.pop()          // ?string, "deploy"
console.log(jobs.length, jobs.at(0), jobs.at(-1))
for job in jobs {
    console.log(job)
}
let waiting queue number         // an empty queue
```

```js
const jobs = new $$deque(['build', 'test'])
jobs.push('deploy')
jobs.unshift('lint')
const next = jobs.shift()
const last = jobs.pop()
// ...
let waiting = new $$deque()
```

`queue T` keeps values of type `T` in order, and they go in and out at both ends. It has the
methods of an array that a queue needs, but `shift()` and `unshift()` do not move the other values,
as they do in an array, so taking the first of 100 000 values costs as much as taking the first of
ten. `queue<T>()` makes an empty queue, and `queue<T>(items)` one with the values of an array or of
another iterable, which it copies.

- **The methods:** `push(...items)` and `unshift(...items)` add values at the end and at the start
  and give the new length; `shift()` and `pop()` take one out at the start and at the end;
  `at(i)` gives the value at a position, from the end if it is negative, `at(-1)` is the last;
  `length` is the number of values and `clear()` removes them all. `shift()`, `pop()` and `at(i)`
  give a `?T`: `null` for an empty queue or a position outside it, where an array gives
  `undefined`. There is no `q[i]`, nor `map` or `filter`: `[...q]` makes an array of the values.
- **`for v in q`** goes over the values from the start, without taking them out. A queue has no
  keys, so `for i, v in q` is an error.
- **Only a queue is a queue:** a `T[]` is not a `queue T`, nor the other way round. A
  `queue number` goes where a `queue ?number` is expected, as an array does, and a queue goes
  where an interface with its members is expected, `{ length number }`.
- **`queue` is a name elsewhere:** it is a type only before the type of its values, `queue number`,
  and makes a queue only before `<T>(`. So a variable may be called `queue`, and `queue < n`
  compares it. `queue<number>` as a type is an error that says to write `queue number`.
- **The zero value** is an empty queue, a new one for each variable and field, as `[]` is for an
  array; a closed `chan queue T` gives an empty queue too.
- **In JS** a queue is an instance of the class `$$deque`, which the module gets when its code
  uses queues: the values are a ring in an array, copied into one twice as large when it is full
  and into one half as large when it is mostly empty. Its fields are data, so a queue goes to
  another thread as a copy, if its values can be copied, and is a queue there too. TypeScript code
  sees its members in the `.d.ts`. The values of a channel and the goroutines that wait for it are
  kept in such queues as well.

### Type declarations

```go
type ID string
type Handler func(string) bool
type Pair { first, second number }
```

`type` gives a type another name: `ID` and `string` are interchangeable (in Go they would be
different types). The shape of objects is usually described with interfaces (section 9).

### Union and literal types

```go
type Filter "all" | "active" | "done"

func show(value string | number) string {
    if typeof value == "string" {
        return value.toUpperCase()
    }
    return value.toFixed(2)         // here value is already a number
}
```

- **`A | B`** is a value of one of the types. Parentheses group: `(string | number)[]`,
  `?(A | B)`. `?` applies to the nearest type, and `func() A | B` is a function that returns a
  union.
- **A literal type** `"all"`, `42` or `true` allows only that value. A union of literals catches
  typos: `filter = "activ"` and `filter == "activ"` are errors.
- **A member of a union** can be used if every type has it: `string | number` has `toString()` but
  not `length`. To get to the rest, the type is narrowed (section 12).
- A literal in code gets a literal type only where one is expected: `let f = "all"` is a `string`,
  and `let f Filter = "all"` is `"all"`.
- Branches of `?:`, array items and the different `return`s of a function without a declared
  result give a union when their types differ: `[1, "a"]` is `(number | string)[]`.
- Unions and literal types have no zero value: `let f Filter` must be initialized.
- **A field by a key whose value is known:** `point["x"]`, or `point[axis]` with
  `axis "x" | "y"`, is the field (or the union of the fields) of the object. A key that is not a
  field is an error.

### Tagged unions

> **Experimental:** may change between releases; see the status at the top.

```go
interface Pickup  { kind "pickup";  shop string }
interface Courier { kind "courier"; address string; floor ?number }
type Delivery Pickup | Courier

interface Order { id number; delivery Delivery }

func where(order Order) string {
    if order.delivery.kind == "courier" {
        return order.delivery.address     // here order.delivery is a Courier
    }
    return order.delivery.shop            // and here a Pickup
}

where({ id: 1, delivery: { kind: "pickup", shop: "Main st." } })
```

- **A tag** is a field that every member of a union has, with a literal type: a string, a number
  or a union of literals (`state "new" | "edited"`). A union may have several tags. Interfaces and
  classes with such a field work the same way.
- **Comparing a tag narrows the value it belongs to:** in `if d.kind == "courier"` the value `d`
  is a `Courier`, and in `else` the other members. `!=`, `!`, `&&`, `||`, a branch that returns,
  `switch d.kind` with its `case` and `default`, and `{if}` and `{switch}` of markup narrow as in
  section 12.
- **An object literal** where a union is expected is checked as the member that its tag chooses:
  `{ kind: "pickup", shop: "..." }` is a `Pickup`, with the usual check of its fields. A tag of no
  member is an error: `"plane" is not a kind of Delivery: write "pickup" or "courier"`.
  When multiple members share the same tag value, written field names can identify the intended
  member. The tag keeps its literal type while the fields are checked.
- `decode<Delivery>(text)` checks such a union when the program runs (section 7), and its result
  narrows too.
- There is no check that a `switch` covers every kind: a `switch` without `default` that leaves a
  kind out is neither an error nor a warning.
- Nothing changes in JS: a tag is an ordinary field, and its comparison an ordinary `===`.

### Generics

Type parameters go in angle brackets after the name, as in TypeScript, and a constraint follows
its parameter:

```go
func first<T any>(xs T[]) ?T {
    return xs.length > 0 ? xs[0] : null
}

interface Box<T> {
    value T
}

type Pair<A, B any> { first A; second B }

class Stack<T> {
    private items T[]
    push(item T) { this.items.push(item) }
    pop() ?T { return this.items.pop() ?? null }
}

const n = first([1, 2, 3])              // ?number
let b Box<string> = { value: "a" }
let s Stack<number> = new Stack()
```

- **A constraint** goes after the name: `<T Named>` means `T` must fit `Named`, and values of type
  `T` have the members of `Named`. `any` means no constraint, and then `T` has no members. Several
  names in a row share one constraint: `<K, V any>`. Interfaces, classes and `type` may leave the
  constraint out: `interface Box<T>`.
- **Type arguments** of a type are written after it: `Box<number>`, `Pair<string, ?number>`. In
  calls they are inferred from the arguments, and failing that, from the expected type:
  `let xs number[] = empty()`. A call may also give them, `empty<number>()`, `first<string>(xs)`:
  types in `<>` right before `(` are type arguments, and anything else is a comparison, so
  `a < b && c > (d)` stays two of them. `new` takes none: `new Stack<number>()` is an error, and
  the variable gets the type, `let s Stack<number> = new Stack()`. If there is nothing to infer
  from, it is an error: `let s = new Stack()`.
- Inside a function, `T` is a type of its own: `return 1` in a function with the result `T` is an
  error. `T` has no zero value, but `make(T)` gives the value of the type of each call ("make"
  below).
- A type can refer to itself: `interface Tree<T> { value T; children Tree<T>[] }`.
- `Box<number>` and `Box<string>` are different types, and so are `Stack<number>` and
  `Stack<string>`.
- A generic class cannot be extended yet: the base after `extends` is a value, as in JS, so
  `extends Stack<number>` cannot be written. Methods with type parameters of their own
  (`map<U any>(...)`) are not supported yet either.
- In JS, generics are erased, as in TypeScript.

### make

`make(T)` is the value of a type, which the compiler computes, so that no type is left in the JS:

```go
interface File {
    name string
    size number
    type ?string
}

type MyNumber number

const a = make(File)                    // { name: "", size: 0 }
const b = make(File[])                  // []
const c = make(number)                  // 0
const d = make(MyNumber)                // 0
```

```js
const a = { name: '', size: 0 }
const b = []
const c = 0
const d = 0
```

- **The value** of a type with a zero value is that zero value: `0`, `0n`, `""`, `false`, `[]`, an
  empty typed array or queue, a closed channel, `null` of `?T` and `any`. An interface or an object
  type is an object of its fields, each with its own value; a field that may be missing, `?T` or
  `any`, is left out. A literal type is its literal: `make(Circle)` with `kind "circle"` gives
  `{ kind: "circle", r: 0 }`. `Map` and `Set` are empty, `new Map()`. A class of Rook whose
  constructor takes nothing is `new Cart()`.
- **No value:** a union, a function, an interface with methods, a type that has itself as a field
  (`next Node`; `next ?Node` is fine), a class whose constructor takes arguments and a class of a
  library (`new Date()` would be the time) are errors that say why.
- Each `make` is a new value: two `make(File)` are two objects.
- `make` is a word here: a program that declares a value `make` gets an error at
  `make(...)` that asks to rename it. `make(x, 1)`, which is no type, is a call.

**In a generic function**, `make(T)` is the value of the type that each call gives T, and so is the
type that `decode<T>(x)` checks against (section 7). The compiler finds the types of the calls in
the module:

```go
func create<T>() T {
    return make(T)
}

const num = create<number>()
const str = create<string>()
```

```js
function create($$Tmake) {
  return $$Tmake()
}

const num = create(() => 0)
const str = create(() => '')
```

- **Called with one type**, the function gets the value in its body: `create<number>()` alone
  makes `function create() { return 0; }`, and the call passes nothing.
- **Called with several, or exported,** it takes what its type parameters give before its own
  parameters: for `make(T)` a function that makes the value, `$$Tmake`, and for `decode<T>` the type,
  `$$Ttype`. A function, not a value, so that each `make(T)` is a new object, as it is without
  generics. Other modules see these parameters too, and so does the `.d.ts`:
  `create<T>($$Tmake: () => T): T`.
- **Never called**, it is left out of the JS with a warning: nothing says what T is.
- A function that passes T on needs it too: `func pair<T>() T[] { return [create<T>(), create<T>()] }`
  passes its `$$Tmake` to `create`, or its one type.
- A function whose body has no `make(T)` or `decode<T>` is as before: its types are erased, and
  nothing is passed.
- Such a function cannot be a value, `const f = create`, since a value has no T: it is called,
  `() => create<number>()`. T must come from the call, `create<number>()`, or from the arguments
  and the expected type.
- Only the type parameters of `func` give values: `make(T)` with T of a class or a method is an
  error.
- With `rook build --no-check`, without the types, `make` writes only what the type as written
  shows (`0`, `""`, `[]`); others are `undefined`.

### null and null safety

The language has one "empty" value, `null`; Rook has no `undefined`. An ordinary `==`
compiles to `===`, but a comparison with `null` stays loose: `x == null` → `x == null`. So it also
catches `undefined` coming from JS code.

`null` can be assigned only to `?T`, `error` and `any`. To use a field or a method of a value of
type `?T`, the type must first be narrowed:

```go
func findUser(id number) ?User { ... }

const u = findUser(1)
console.log(u.name)                  // error: u may be null
console.log(u?.name)                 // fine: the type is ?string
console.log(u?.name ?? "anonymous")  // fine: the type is string

if u != null {
    console.log(u.name)              // here u is a User
}

if u == null {
    return
}
console.log(u.name)                  // and here: on null the function has returned
```

- Narrowing works for local variables, parameters and paths of fields from them: in
  `if user.boss != null` the value `user.boss.name` can be read (section 12). A field of `this`
  (`this.user`) is first put into a `const`.
- `error` always allows `null`; there is no need to write `?error`. A function that gets an error
  already checked takes `Error`, which does not: `func describe(err Error) string`.
- `x!` takes a value not to be `null`, as in TypeScript: `env.PORT!` is a `string`. Nothing is
  checked at runtime, so a wrong `!` fails where the value is used; a check or `??` is safer. The
  `!` is right after the value, so `!x` before one stays a negation.
- `xs[i]` has the type `T`, not `?T`: the compiler does not catch indexes out of bounds (nor does
  TypeScript by default).
- Values of type `any`, including everything imported from JS modules without types, are not
  checked.

## 4. Functions

```go
func add(a, b number) number {
    return a + b
}

func greet(name string) {          // without a result type it returns nothing
    console.log(`Hello, ${name}`)
}
```

```js
function add(a, b) {
  return a + b
}

function greet(name) {
  console.log(`Hello, ${name}`)
}
```

Adjacent parameters of the same type can be grouped: `a, b number` is the same as
`a number, b number`.

An object type is a result when the body follows it, `func origin() { x, y number } { ... }`; in
parentheses, `({ x, y number })`, it is one anywhere.

### Default values and the rest of the arguments

```go
func greet(name string = "you", times = 1) string {
    return name.repeat(times)
}

func log(level string, ...parts any[]) {
    console.log(level, ...parts)
}

greet()                    // "you"
log("info", "saved", 3)
```

- Parameters with default values come last and may be left out in a call. A default value without
  a type gives the parameter its type, `times = 1`, and sees the parameters before it.
- `...parts any[]` takes the arguments after the others in an array; it is the last parameter, and
  each argument is checked against the type of the elements.
- Both are written the same way in functions, methods, constructors, `func` literals and arrow
  functions, and stay the same in JS.

### Multiple results

```go
func divmod(a, b number) (number, number) {
    return Math.floor(a / b), a % b
}

const q, r = divmod(17, 5)
const _, rest = divmod(17, 5)      // _ skips a value
```

```js
function divmod(a, b) {
  return [Math.floor(a / b), a % b]
}

const [q, r] = divmod(17, 5)
const [, rest] = divmod(17, 5)
```

The rules are as follows:

- several values can only be returned with `return` and unpacked at once into variables in
  `let`/`const` or in an assignment;
- the number of variables must match the number of values;
- `divmod(17, 5) + 1` is a compile error.

### Compile-time evaluation

Declare a `comptime func` at module scope and call it directly. Every call is evaluated
during compilation. An ordinary function can participate in evaluation and also run at
runtime. Here the compiler substitutes 144 and removes both functions.

```go
func square(x number) number {
  return x * x
}

comptime func area(side number) number {
  return square(side)
}

const size = area(12)
console.log(size)
```

Supported values are numbers, strings, booleans and null. Evaluation supports local
and module constants, arithmetic, comparisons, logical operators, branches and recursion.
Supply every argument explicitly. Calls must target functions in the same module and
return one scalar. Exporting a compile-time function, evaluating effects or reading runtime
values produces a diagnostic. The module budget is 100,000 steps, with expression depth
limited to 128 and strings limited to one million UTF-16 code units.

A `comptime { ... }` block is an expression. Its result type comes from the context
or is inferred from its returns. Evaluation must return one value. The block can
call ordinary functions and use known constants. Here the compiler substitutes
the array `[0, 1, 4, 9]`.

```go
func square(x number) number {
  return x * x
}

const table = comptime {
  let values number[] = []
  for let i = 0; i < 4; i++ {
    values.push(square(i))
  }
  return values
}

console.log(table)
```

Blocks support local `let` and `const`, single-variable assignment, compound
arithmetic assignments, `++`, `--`, `if` and `for` loops with or without a condition.
Arrays support indexing, `length` and `push` on arrays created in the current block.
Give an empty array a type. Nested blocks may read outer locals. Mutating outer
variables or arrays is forbidden. Results can be scalars or nested arrays of
scalars. A module can materialize up to 100,000 result nodes with array nesting
limited to 128.

### Typed code

Inside `comptime`, `quote { ... }` builds a value of type `Code<T>`, where `T`
is the result type of the expression. A call from runtime code captures the
entire expression of type `T` for a `Code<T>` parameter. Inside `comptime`,
pass a code fragment such as `quote { 2 }`. Ordinary parameters require
known values. The call below expands to `left + 24`.

```go
comptime func move(x Code<number>, index number) Code<number> {
  return quote { $x + ${index * 8} }
}

let left = 10
const position = move(left, 3)
console.log(position)
```

Rook evaluates `$name` and `${expression}` during compilation. Values become
literals. Code fragments retain their expression precedence. Each occurrence
inserts a separate copy. In `$x + $x`, a call to `next()` runs twice. To evaluate
it once, bind a local variable in the generated block. Outside `quote`, `$x`
is an ordinary identifier.

Statement sequences and calls without a result have type `Code<void>`. Use them
as standalone statements. Template locals and parameters get fresh names for
each expansion. The compiler checks the expanded code again and reports an
error if shadowing changes the binding of an external name. Use splices to
compose nested fragments. Expansion shares the `comptime` result node limit.

### Compile-time decorators

Declare `comptime dec` at module scope. Its first parameter receives a description
of the target from `rooklang/compiler`. Use `Function` for a function and
`Component` for a component. Supply the remaining arguments explicitly in
`@name(...)`. They must be known at compile time. Here the compiler inserts
`console.log("cube")` at the start of the function. The decorator and compiler
API import disappear from the JS.

```go
import { Function } from "rooklang/compiler"

comptime dec traceCall(target Function) {
  target.before(quote { console.log(${target.name}) })
}

@traceCall
func cube(n number) number {
  return n * n * n
}

console.log(cube(3))
```

- Both targets expose `name`, `before(code Code<void>)`, `diagnostics.error(message)`
  and `diagnostics.warning(message)`. Diagnostics point to the decorator use.
  Insertions run in source order, from top to bottom.
- A function exposes `params` and `result` (the result type as text). The
  `replace` method takes a quoted expression and replaces the function body
  with a return of that expression. The compiler checks the type at the insertion
  site. Two replacements of the same function are an error.
- A component exposes `props` and `states`. Parameters and states expose `name`
  and `type` (the type as text). A parameter also exposes `value`, a code fragment
  referring to the parameter. For example, `${target.params[0].value}` within a
  quote inserts a reference to the first parameter. Use `for x in items` to iterate.
- Import an `export comptime dec` by name from a Rook module. For npm packages,
  expose the `.rk` source path through `exports` in `package.json`. The bounded
  `comptime` evaluator runs the decorator. A package may use local functions for
  computations. The compiler checks generated references in the consuming module.

### State hooks

`target.states` describes the component's own `state` variables. A decorator
can register hooks for each variable. During compilation the compiler calls
the supplied arrow function with a code fragment that reads the current
state value. The function returns `Code<void>`. In this example,
`console.log("count", count)` runs after `count++`.

```go
import { Component } from "rooklang/compiler"

comptime dec trace(target Component) {
  for field in target.states {
    field.onWrite((value) => quote {
      console.log(${field.name}, $value)
    })
  }
}

@trace
comp Counter() {
  state count = 0
  return <button onClick={count++}>{count}</button>
}

document.body.append(<Counter />)
```

- `onInit` runs once per instance immediately after the state declaration.
- `onWrite` runs after a write, including a repeated assignment of the same value.
  This covers assignments, increments, `bind:` and object and array mutations
  recognized by Rook, including those through aliases.
- `onChange` runs after `onWrite` when the new value differs from the previous one
  according to `Object.is`. Mutating an array preserves its identity. Replacing
  it with another array triggers the hook.
- `afterUpdate` runs after derived values, dependent markup and effects have
  updated. Writes before markup creation run `onWrite` and `onChange` and skip
  `afterUpdate`.

Within each phase hooks run in registration order. A single assignment to several
variables runs the hooks of each affected state once. Writes inside a called
function are handled at the write site. The compiler checks inserted code in the
component's context. Direct writes to component state from a hook are forbidden.
Use hooks for observation, including calls to helpers that leave state untouched.

### DOM operations

The [rook-dom decorator](../packages/rook-dom/index.rk) defines operations on
ordinary DOM nodes. A component with `@dom` keeps standard tags, types,
attributes, SVG, bindings and update rules.

```go
import { dom } from 'rook-dom'

@dom
comp Counter() {
  state count = 0
  return <button onClick={count++}>Clicks {count}</button>
}
```

When a schema registers no custom tags through `markup.element`, the compiler
applies its operations to DOM markup. `markup.create(tag)` creates an HTML
element. `markup.text(value)` creates a text node for changing text, and
`markup.updateText(node, value)` updates that same node. Static strings can
go directly to `markup.append(parent, child)`. The compiler batches adjacent
insertions for the standard `append` call. `markup.event(node, name, handler)`
receives the DOM event name, such as `"click"`. `markup.remove(parent, child)`
detaches a node when a branch, list or content changes. Each operation takes a
callback returning `quote`. The compiler checks the expanded code against the
operand and result types.

Ordinary browser components use the operations of `@dom` by default. The compiler embeds the Rook source and expands it once. No runtime import is needed. Run `npm run dom:check` to
compare implicit and explicit `@dom` on the component examples and measure compilation
time. Server markup uses its own HTML generator.

### Custom markup

A `comptime dec` registers tags with `target.markup` before the compiler checks
the component's markup. The schema applies only to that component. Here
`<text>` has type `Label` and `fontSize` has the type of `size`. In ordinary
`<svg>` markup, `<text>` retains its SVG meaning.

```go
import { Component } from "rooklang/compiler"

class Label {
  text string = ""
  size number = 16
}

comptime dec scene(target Component) {
  const text = target.markup.element("text", Label)
  text.property("fontSize", "size")
}

@scene
comp Caption() {
  return <text fontSize={20}>Hello</text>
}
```

- `markup.element(name, Constructor)` takes a lowercase tag name and a typed
  constructor. Public writable instance properties become attributes.
  `element.property(name, path)` adds an alias for a path such as
  `style.fontSize`. Methods and read-only properties are excluded. Write
  attributes explicitly.
- `element.event("onTap", Tap)` gives `event` the instance type of `Tap`.
  A public function field such as `onTap` also defines an event using the
  type of its first parameter. Both handler bodies and supplied functions
  are checked.
- `element.children(Node)` accepts nodes of type `Node` and its subclasses.
  A `children Node[]` field can supply the type. A node with a string `text`
  property and no child type accepts text and numbers. Other nodes without
  a child type take no children.
- `markup.result(Node)` sets the component result type. Otherwise the compiler
  infers it from returned elements. `markup.children(Node)` gives a
  `children Content` parameter the type `Node[]` inside the component.
  This lets a component with a `<canvas>` root accept scene nodes.
  Inserting a scene node directly in DOM markup is an error.

The compiler uses `new Constructor()`, assigns properties, writes handlers
to fields such as `onTap`, and pushes children into `children`. The [PixiJS decorator](comptime.md#pixijs-decorator) supplies operations through `quote`.

`markup.create((tag) => quote { ... })` supplies one creation expression.
The tag operand holds the tag name. For `onTap`, the event operation receives
`"tap"`. The compiler checks the expanded operations against the node types
and emits them in JS. State changes update dependent properties and text.
Dynamic child blocks rebuild in markup order. Removing a block detaches its
children before cleaning up the nodes it owns. `markup.children` passes an
array of nodes without a DOM fragment.

The [rook-pixi package](../packages/rook-pixi/index.rk) uses these operations
for PixiJS. In the [example](../examples/pixi.rk), `Canvas` accepts scene nodes
and `View` updates text on `pointertap`. Run `npm run pixi:dev` from the
repository root. Use `npm run pixi:check` to verify the scene in Chrome.

### Anonymous functions

```go
const square = func(x number) number { return x * x }
const sum = (a, b number) => a + b
const doubled = nums.map(x => x * 2)      // the type of x comes from the context
```

Arrow functions are as in JS, with Rook types. If the type of a parameter cannot be inferred
from the context, it must be written.

A `func` literal compiles to an arrow function too, so `this` inside it is the `this` of the
surrounding method, not a new one as with `function` in JS.

### defer

`defer` postpones a call until the function exits: on `return`, at the end of the body or on an
exception.

```go
func readConfig(path string) (string, error) {
    const fd = fs.openSync(path, "r")
    defer fs.closeSync(fd)

    const text = fs.readFileSync(fd, "utf8")
    if text == "" {
        return "", error("empty config")
    }
    return text, null
}
```

```js
function readConfig(path) {
  const fd = fs.openSync(path, 'r')
  try {
    const text = fs.readFileSync(fd, 'utf8')
    if (text === '') {
      return ['', new Error('empty config')]
    }
    return [text, null]
  } finally {
    fs.closeSync(fd)
  }
}
```

The rules are as follows:

- the function and its arguments are evaluated at the `defer`, and the call happens on exit;
- several deferred calls run in reverse order;
- if a deferred call throws, the others still run;
- `defer` belongs to the whole function, not to a block: a `defer` in a loop adds a call on every
  iteration, and all of them run when the function exits;
- `defer` is allowed only inside functions and methods;
- inside `defer { ... }` there can be no `return`, and `break` and `continue` only in loops nested
  in it: deferred code cannot change how the function ended.

```go
func countdown() {
    for let i = 0; i < 3; i++ {
        defer console.log(i)
    }
}
// countdown() prints 2, 1, 0
```

For several actions there is a block form; its content runs as a whole on exit:

```go
defer {
    conn.close()
    console.log("connection closed")
}
```

If all the `defer`s are at the top level of the function's body, the compiler writes nested
`try/finally`, as in the example above. If a `defer` is inside an `if` or a loop, the deferred calls
are collected in a stack and run in `finally`.

## 5. Concurrency

JavaScript runs a program in one thread. Rook keeps that thread for waiting and gives the
work that keeps a processor busy to other threads, using channels: an async function waits for
a timer or the network in the same thread, `go f(x)` runs a function as a goroutine, on another
processor, and channels and `select` pass values between goroutines in any thread. The compiler
checks that what goes to another thread can be copied there.

### Async functions

```go
async func loadText(url string) (string, error) {
    const response = await fetch(url)
    if !response.ok {
        return "", error(`HTTP ${response.status}`)
    }
    return await response.text(), null
}

const text, err = await loadText("/hello.txt")
```

```js
async function loadText(url) {
  const response = await fetch(url)
  if (!response.ok) {
    return ['', new Error(`HTTP ${response.status}`)]
  }
  return [await response.text(), null]
}

const [text, err] = await loadText('/hello.txt')
```

`async` is written before `func`, before a method of a class (`async load() string`), before a
`func` literal and before an arrow function (`async x => ...`).

- **The result types are what `return` gives;** the function itself returns a Promise of them:
  `loadText` has the type `func(string) Promise<(string, error)>`. So the results are written as
  in any function, also several of them; `Promise<string>` as the result of an async function is
  an error.
- **`await p` waits for the Promise and gives its value.** The results of an async function are
  unpacked from it as from a call: `const text, err = await loadText(url)`. `await` of a value
  that is not a Promise gives the value itself, as in JS.
- **Where `await` is allowed:** in async functions and at the top level of a module, since
  modules are ES modules. Not in `defer`: deferred code runs when the function ends and cannot
  wait. Not in markup: its code runs again on updates. A component cannot be async: load the data
  in `mount` or in an event handler.
- **An event handler may be async:** `onClick={async () => { user = await load() }}`. A change of
  state after `await` updates the markup like any other.
- A `defer` of an async function runs when it ends, after everything it has waited for.

A Promise made by hand gets its type from the declared one:

```go
async func sleep(ms number) {
    const done Promise<number> = new Promise(resolve => setTimeout(() => resolve(ms), ms))
    await done
}
```

Without a declared type, what it gives is inferred from the calls of `resolve` in the callback:
`new Promise(resolve => resolve(1))` is a `Promise<number>`, and calls with a number and a string
make it `Promise<number | string>`. A `resolve` that is not called, or is passed on, as a pause is
written, `await new Promise(resolve => setTimeout(resolve, 5))`, gets values the callback does not
show: then the promise gives nothing, `Promise<void>`, and a value given to `resolve` elsewhere is
an error that asks for the type. That is so for the parameters of the functions that a callback
gets, as `resolve`; a parameter of the callback itself, `apply(x => ...)` of
`func apply<T>(f func(T))`, still needs its type.

### Goroutines

```go
func countPrimes(from, to number) number {
    // ...
}

const PART = 1_000_000
const parts = await Promise.all([0, 1, 2, 3].map(i => go countPrimes(i * PART, (i + 1) * PART)))
go countPrimes(0, 100)              // nothing waits for it
```

```js
const parts = await Promise.all(
  [0, 1, 2, 3].map((i) => $$go('countPrimes', [i * PART, (i + 1) * PART])),
)
$$go('countPrimes', [0, 100])
```

`go f(x)` calls `f` as a goroutine, in another thread, and the program goes on without waiting for
it. Goroutines run at once, on different processors: the threads are a pool of workers, Web
Workers in the browser and worker threads in Node, and a worker can run several goroutines (see
"The pool" below).

- **What `go` calls:** a function declared at the top level of the module, an imported one, or a
  function literal, `go func(n number) { ... }(i)`. Its worker loads the functions that `go` calls, with the declarations and the imports that their
  code uses, but not the rest of the module and not its top-level code. The modules it imports run
  their top-level code in the worker too.
- **A function literal** captures local names at dispatch. The compiler puts these captures in the
  first parameters of the worker function and passes them through the generated `$$go` call.
  Ordinary captured objects, arrays, and other data are copied between threads. Changes to
  the worker's copy do not update the caller's closure, and rebinding captured names is an error.
  To coordinate goroutines, send values through a `chan` or put shared state in a `struct` and
  protect concurrent access with `rwMutex`.
- **Copies:** ordinary arguments and results are copied
  (the structured clone of `postMessage`). So they are data: numbers, strings, `bool`, arrays,
  objects of interfaces without methods, `Map`, `Set`, `Date`, typed arrays, queues, `error`, and
  instances of a `data class` (section 8), which keep their class. A function, an instance of another
  class or a DOM element is a compile error: its copy would lose its methods.
  Changing a copy does not change the original.
- **Structures:** named structures automatically use shared memory at supported `go` and
  `go for` boundaries and when sent to another thread over a typed structure channel.
- **Moving instead of copying:** `transfer(x)` gives `x`, an `ArrayBuffer` or a typed array, and
  marks its buffer: the next time it goes to another thread, as an argument, a result or through a
  channel, it moves there without a copy, and here it is left empty (the transfer list of
  `postMessage`). `go sum(transfer(data))` passes a large array for free; `data.length` is 0 after
  it.
- **Worker scope:** the function cannot access mutable module bindings, components, or markup.
  Pass values explicitly or use a channel to communicate with the owner thread.
- **The result:** as an expression, `go f(x)` is a Promise of what `f` returns, or of what its
  Promise gives for an async `f`: `const n, err = await go load(id)`. As a statement nothing waits
  for it, and an exception in it is not caught: in Node it ends the program, like a panic in Go.
- **The pool:** the workers start on the first `go`, normally targeting one per logical processor, and the modules of
  the program share them. A call waits in a queue for a compatible free worker of its module, one whose
  thread is not running code: a worker that is busy with a long call gets no more, and the next
  call goes to the first worker that is free. A worker runs several calls at once while they wait
  in `await`, so a call goes to a free worker without calls, else to a new worker, else to a free
  worker whose calls wait. When there are as many workers as processors, an idle worker of another
  module makes room, unless it keeps channels. In Node, idle workers do not keep the program
  running, but, unlike Go, the program waits for the goroutines that run, even for one that waits
  forever to send to a channel nobody reads, and for a worker whose channel it waits for. `go`
  inside a goroutine normally runs in the same worker.
- When workers are starting, the scheduler reserves queued calls for them. A worker waiting
  in `await` retains an estimate of its remaining computation. For a known first mutex
  acquisition, dispatch may briefly wait for contention to ease. The worker still takes the lock.
- A nested call or a final computation after a wait can share work with idle workers of the
  same module when the compiler proves it is an independent numeric reduction. Only numeric
  inputs travel. An executing reduction keeps its accumulator and may yield between chunks.
  Locks, cleanup, captured state and the caller's Promise stay with the original worker.
  This includes nested numeric ranges and private numeric array literals with proven
  in-bounds access. The original worker evaluates waits and intermediate scalar expressions
  in source order. Each invocation keeps its own buffers across checkpoints. After two
  suspended calls, the scheduler may start a fourth worker alongside the third.
  The compiler checks every branch of an `if` and keeps dependent accumulators in source
  order. Private `float32` and `float64` arrays created with `make` can have a runtime length
  when the indices stay in bounds. Shared arrays stay on the original path. A browser can
  queue a solitary directly awaited numeric computation while the first worker loads.
  A worker may combine complete periods of additive integer updates when their increments
  repeat independently of the accumulated values and every intermediate result is exact.
  Partial periods and the final return expression still run in source order.
- **Scheduling.** The compiler identifies computations that can share a module worker.
  Several simple expressions with scalar arguments can travel in a single message.
  Each call keeps its own result, error and cancellation. The pool opens a direct port pair
  when a worker receives a channel owned by another worker. If a goroutine may pass channels
  through other channels or analysis is inconclusive, the pool connects potential relays
  in advance.

The worker module goes next to the module: `rook build app.rk` writes `app.js` and
`app.worker.js`, `rook run` compiles it on the fly, and the Vite plugin gives it to Vite, which
bundles it as a worker.

`go` is for work that keeps a processor busy. Waiting, for a timer or the network, needs no
thread: the call of an async function without `await`, `search(query, out)`, runs in the same
thread at once with the rest of the program, sharing its memory, as goroutines of Go share theirs.
It talks to the others through channels as well.

### go for

```go
async func lighten(pixels Uint8ClampedArray, amount number) {
    go for i, v in pixels {
        pixels[i] = v + (255 - v) * amount
    }
}
```

```js
async function lighten(pixels, amount) {
  await $$goFor($$go, '$$goroutine0', pixels, amount)
}

// app.worker.js
async function $$goroutine0(pixels, $$from, amount) {
  for (let $$i = 0; $$i < pixels.length; $$i++) {
    const i = $$from + $$i
    const v = pixels[$$i]
    pixels[$$i] = v + (255 - v) * amount
  }
  return $$transfer(pixels)
}
```

`go for i, v in items` is a parallel loop over an array: the array is split into parts, each part
runs as a goroutine, and the loop waits for all of them, as a `WaitGroup` would. After it, the
array has what the body wrote into it.

- **What it goes over:** an array `T[]` or a typed array (`float64[]`, `byte[]` and the others)
  whose elements can be copied, as the arguments of `go`. `i` is the index in the
  whole array, `v` the element; one variable gets the element, as in `for`.
- **Its own element:** a worker gets only its part, so the body uses the array only as `items[i]`,
  with the index of the loop, to read the element or write it. Other elements, such as neighbours,
  come from another array: `go for i, _ in out { out[i] = (src[i - 1] + src[i + 1]) / 2 }`. The
  array that the body writes is a name, the one in the header.
- **Other names** that the body uses are copied to each worker, as for a function literal of `go`:
  they must be data, and the body cannot change them or the names of the module, since only a copy
  would change. The results go into the array, or through a channel.
- **It waits,** so it is allowed where `await` is: in async functions and at the top level of a
  module. An exception in a part fails the loop, as in `Promise.all`. `continue` skips an element;
  `break`, `return` and `defer` are errors, since the parts run at once and apart from the
  function.
- **Parts:** up to four per processor, each to the first worker that is free, so that the workers end at
  about the same time when some elements take longer than others (in `isPrime(i)` the large `i`)
  or some processors are slower. The other names are copied with each part, so if one of them is an
  object or an array, there is one part per processor.
- **Memory:** the part of a typed array is a copy that moves to its worker and back with
  `transfer`, and goes into the array with `set`; the part of a `T[]` is copied there and back. If
  the body writes nothing into the array, nothing comes back. A typed array on a
  `SharedArrayBuffer`, `make(float64[], n, shared)`, is not copied: the workers write into it.
  Only a page with cross-origin isolation (the COOP and COEP headers) can make one; GitHub Pages, where the site of Rook
  is, cannot send them, so its playground copies.
- Inside a goroutine, `go for` runs its parts in the same worker.

### Channels

```go
async func square(jobs chan number, results chan number) {
    for n in jobs {
        results <- n * n
    }
}

const jobs = chan<number>(10)          // room for 10 values
const results = chan<number>()          // no room: a send waits for a receiver
go square(jobs, results)
go square(jobs, results)
for let n = 1; n <= 4; n++ {
    jobs <- n
}
close(jobs)
for let i = 0; i < 4; i++ {
    console.log(<-results)
}
close(results)                          // every result is received
```

```js
const jobs = $$channels.make(10, 0)
const results = $$channels.make(0, 0)
// ...
await $$channels.send(jobs, n)
// ...
console.log(await $$channels.receive(results, false, 0))
```

Channels pass values between goroutines. `chan T` is the type of a channel of `T`, and
`chan<T>(size)` makes one with room for `size` values; `chan<T>()` has none. `chan(stream, size)`
makes one that receives a stream (see "Streams" below).

- **`ch <- v` sends a value** and waits until the channel takes it: while the channel has room,
  at once, and otherwise until a receiver comes. **`<-ch` receives a value**, waiting until there
  is one. Both wait, so they are allowed where `await` is, in async functions and at the top
  level of a module, and compile to `await`.
- **`for v in ch`** receives values until the channel is closed and empty.
- **`close(ch)`** closes the channel: nothing more goes in, and a send to a closed channel or a
  second `close` throws. A closed, empty channel gives the zero value of its type at once,
  and `const v, ok = <-ch` tells it: `ok` is `false`. A type without a zero value (an
  interface, a class) gives `null`, so `<-ch` of a `chan Point` is a `?Point`.
- **The zero value** of a channel type is `Channel.EMPTY`, one channel for all types, which is
  closed: receiving from it gives the zero value of the type at once, which the code that
  receives passes, and `ok` is `false`; `for v in ch` ends at once, and a case of `select` with it
  always goes on. A send to it goes nowhere, and `close` does nothing. So `let results chan
number` is a channel that is safe to use before it is given one; a `?chan T` is `null` until
  then, and a `null` channel turns its case of `select` off.
- **A channel that is never closed is a warning,** and so are a topic and a `tick`: a tick runs
  and a topic listens until they are closed, and `for v in ch` waits for a close that does not
  come. A variable made by `chan<T>()`, `topic<T>()` or `tick(ms)` (or `Channel.make` and the like)
  counts as closed when some line closes it, `close(ch)`, or when it goes to a function of the
  module that closes that parameter: `go produce(jobs)` with `close(out)` in
  `produce(out chan<- number)`. A channel that goes where the module does not see what happens to
  it, to another module, into an object, out of a function or through a channel, is left to that
  code, and so are an exported variable, `after(ms)` and `chan(stream)`, which close themselves.
  A warning does not stop the build.
- **Between threads:** by default a channel goes to another thread as its id, so goroutines in different
  workers and the main thread share its queue. Ordinary values sent between threads are copied.
  A typed structure channel passed directly through `go` sends a shared handle, so the receiving
  thread sees the same structure, including its methods and mutexes. Within one thread a value
  is passed itself. The queue lives in the thread that made the channel, and the
  other threads ask that thread directly, each through a port of its own: workers pass values to
  each other also while the main thread is busy. A channel that goes on with a case of a `select`
  over channels of several threads locks the `select` first, so only one case goes on.
  A channel that no value holds any more, in any thread, is forgotten.
- `chan number` is not a `chan ?number`: a channel both takes and gives values, so the types must
  be the same.
- **One direction:** `chan<- T` only sends and `<-chan T` only receives: a function that
  takes `out chan<- string` can only send to it, and `close` it. A `chan T` goes where either is
  expected, but not the other way round. `<-` goes with the leftmost `chan`, so `chan<- chan T` is
  a channel that sends channels, and a channel of `<-chan T` is written `chan (<-chan T)`.
- **Private channels.** When the compiler proves paired operations on a local one-slot buffer
  ready, it can store the value in a variable. A ready operation still yields at its await.
  A dedicated producer and consumer of numbers or booleans can share a queue in memory.
  FIFO order, capacity, waiting on a full buffer and draining after close all still apply.
  Without shared memory the ordinary queue handles these operations.
- **Ports.** When a channel crosses workers, the runtime connects a participant to the queue
  owner as needed. Sending channels through other channels can require additional connections.

### select

```go
select {
case job = <-jobs:
    work(job)
case msg, ok = <-control:
    if !ok {
        return
    }
case results <- last:
    console.log("sent")
case <-quit:
    return
default:
    console.log("nothing is ready")
}
```

```js
{
  const [$$case, $$received, $$ok] = await $$channels.select(
    [{ channel: jobs }, { channel: control }, { channel: results, value: last }, { channel: quit }],
    true,
  )
  switch ($$case) {
    case 0: {
      const job = $$received
      work(job)
      break
    }
    // ...
  }
}
```

`select` waits until one of several operations on channels can go on, does it and runs its case. A case receives, `case v = <-ch:` or `case <-ch:`, or sends, `case ch <- v:`.

- **The variables of a case:** `case job = <-jobs:` declares `job` for that case only, and
  `case msg, ok = <-control:` gets `ok` as `v, ok = <-ch` does. They are always new variables: to
  keep the value, assign it in the case.
- **Which case:** one that can go on at once, a random one if several can; otherwise `default`, if
  there is one; otherwise `select` waits for the first one that can.
- When a local operation is ready, `select` commits it synchronously. The chosen case starts in a
  microtask after one `await`, as does an immediate `default`.
- **A null channel** turns its case off: the channel of a case may be
  a `?chan T`, and a case whose channel is `null` never goes on. So a loop can stop waiting on a
  channel by setting a variable to `null`.
- `break` inside a case leaves the `select`.
- `select` waits, so it is allowed where `await` is. It is a keyword only before `{`: elsewhere
  `select` is an ordinary name.

### Timers and cancel

```go
const ticks = tick(100)
const done = chan<number>(1)
const task = go async func() {
    done <- countPrimes(100_000_000)
    close(done)                         // one value, and nothing more
}()

select {
case n = <-done:
    console.log(n)
case <-after(500):
    cancel(task)
}
close(ticks)
```

```js
const ticks = $$channels.tick(100)
// ...
const [$$case, $$received, $$ok] = await $$channels.select(
  [
    { channel: done, zero: 0 },
    { channel: $$channels.after(500), zero: 0 },
  ],
  false,
)
// ...
$$cancel(task)
```

- **`after(ms)`** is a `<-chan number` that gets the time (`Date.now()`) once, after `ms`, as
  `time.After` in Go: `case <-after(500):` is a timeout.
- **`tick(ms)`** is a `chan number` that gets the time every `ms`, as `time.Tick`. A tick that
  finds the last one not received yet is dropped. `close(ticks)` stops it; until then, in Node, it
  keeps the program running.
- **`cancel(task)`** stops a goroutine, given the Promise of `go`: a call that waits for a worker
  leaves the queue, and a running one stops with its worker (`terminate()`), even in the middle of
  a loop. Its Promise fails with "goroutine cancelled", and nothing else fails because of it if
  nobody waits for it. The other calls that wait in that worker in `await` fail too, and the
  channels that the worker made are gone. For nested `go`,
  `cancel` makes its Promise fail, but code that has started goes on. A Promise that is not of
  `go`, or of one that has finished, is left as it is.
- `after`, `tick` and `cancel` are predeclared, like `close`: a declaration with one of these names
  hides them.

### Signals and cancellation

> **Experimental:** may change between releases; see the status at the top.

```go
import { createServer } from "node:http"

const stop = signal("SIGINT", "SIGTERM")
const server = createServer(handle).listen(8080)
console.log("stopping on", <-stop)          // waits for Ctrl+C or for the process manager
close(stop)
server.close()

async func load(url string, request Request) (string, error) {
    const response, err = try await fetch(url, { signal: request.signal })
    // ...
}

select {
case body = <-results:
    reply(body)
case reason = <-done(request.signal):       // the client has gone
    console.log("cancelled:", reason)
}
```

```js
const stop = $$channels.signal('SIGINT', 'SIGTERM')
// ...
const [$$case, $$received, $$ok] = await $$channels.select(
  [{ channel: results, zero: '' }, { channel: $$channels.done(request.signal) }],
  false,
)
```

A server stops when the process manager tells it to, with a signal, and a request stops when its
client goes, with an `AbortSignal`. Both become channels, so that `select` waits for them with the
rest, as `signal.Notify` and the `Done()` of a `context.Context` do in Go.

- **`signal(...names)`** is a `chan string` that gets the name of each signal that comes:
  `signal("SIGINT", "SIGTERM")`. While it listens, the signals do not end the process, and, as a
  `tick`, it keeps the program running until `close(stop)`; then the signals do what they did
  before. A signal that finds the last one not received yet is dropped. Only Node has signals, and
  only its main thread gets them; a name that does not start with `SIG` is an error, and a signal
  that is never closed is a warning. Make it once, before the loop that waits for it: each
  call listens anew.
- **`done(abortSignal)`** is a `<-chan any` that gets the reason of the `AbortSignal` when it
  aborts, and is closed then: `case reason = <-done(request.signal):` gives the reason, and a
  `case <-done(...)` goes on at once after the abort. An `AbortSignal` that has aborted already
  gives its reason at once.
- **`abortSignal(ch)`** is an `AbortSignal` that aborts when the channel gets a value, with the
  value as its reason, or is closed, for the APIs that take one: `fetch(url, { signal:
abortSignal(stop) })`. It receives that one value, as any receiver of the channel would.
- `rook run` gives the program the `SIGTERM` and `SIGHUP` that it gets, and waits for it; Ctrl+C
  reaches the program by itself, as a terminal sends it to both.
- `signal`, `done` and `abortSignal` are predeclared, like `after`, and are also functions of
  `Channel`.

### Streams

> **Experimental:** may change between releases; see the status at the top.

```go
async func countWords(chunks <-chan string) number {
    let words = 0
    for chunk in chunks {
        words += chunk.split(" ").length
    }
    return words
}

const response = await fetch("book.txt")
const text = response.body?.pipeThrough(new TextDecoderStream())
const chunks, failed = chan(text, 4)
const words = await go countWords(chunks)
const err = <-failed
```

```js
const [chunks, failed] = $$channels.fromStream(text, 4, '')
const words = await $$go('countWords', [chunks])
const err = await $$channels.receive(failed)
```

A `ReadableStream`, such as the body of a `fetch` response, goes into a channel, and a channel
becomes a stream, so that goroutines make pipelines over the network.

- **`chan(stream, size)`** gives two channels: a `chan T` with room for `size` values that receives
  the chunks of a `ReadableStream<T>`, and a `<-chan error` that gets the error of the stream, or
  `null` at its end, as the `errc` of the pipelines of Go. Both are unpacked: `const chunks, failed
= chan(body)`. The chunks of a body are `byte[]`; `pipeThrough(new TextDecoderStream())` makes
  them strings.
- **Backpressure:** the next chunk is read only when the last one is in the channel, so the room
  of the channel is all that is read ahead: when it is full, the stream is not read, and the
  network waits.
- **The end:** when the stream ends, the channel is closed and `failed` gets `null`; when it fails,
  as when the connection is lost, the channel is closed after the chunks it got, and `failed` gets
  the error. `close(chunks)` cancels the stream, and `failed` gets `null`. A `null` stream, as the
  body of a response without one, gives a closed channel.
- **Threads:** the stream is read in the thread that called `chan`, and the channel goes to a
  goroutine as any channel does: its chunks are copied there.
- **`stream(ch)`** is a `ReadableStream<T>` of the values of a `<-chan T` that ends when the
  channel is closed: `new Response(stream(lines))`. It reads one value for each read of the
  stream, so the room of the channel is all it holds. A reader that cancels the stream stops
  reading the channel; the channel is not closed, since its senders would fail.
- `stream` is predeclared, like `after`.

### Topics

> **Experimental:** may change between releases; see the status at the top.

```go
interface CartEvent {
    kind "add" | "remove"
    id number
}

const cart = topic<CartEvent>("cart")
let items number[] = []

func add(id number) {
    items.push(id)
    cart <- { kind: "add", id }      // to the other tabs; waits for nobody
}

async func follow() {
    for e in cart {                  // what the other tabs send
        if e.kind == "add" {
            items.push(e.id)
        }
    }
}

func stop() {
    close(cart)                      // follow() ends
}
```

```js
const cart = $$topics.make("cart", null);
// ...
$$topics.publish(cart, { kind: "add", id });
// ...
for await (const e of $$channels.range($$topics.listen(cart))) {
```

A topic passes values between the tabs of a site, as a channel passes them between goroutines:
`topic T` is the type of a topic of `T`, and `topic<T>(name)` makes one, over the
`BroadcastChannel` of that name. Every tab of the site, and every worker, that makes a topic of
the name and listens to it gets each value. It is a type of its own, not a `chan`: a channel gives
each value to one receiver and its sender waits for room, while a topic gives each value to all who
listen and its sender waits for nobody.

- **`t <- v` sends** the value to the other tabs and goes on at once: nothing is kept here, and
  nothing waits for a receiver. So a send is allowed anywhere, in a function that is not async and
  in an event handler, `onClick={() => { cart <- event }}`. The tab that sends does not get its own
  value, as a `BroadcastChannel` does not hear itself: it has applied the change already.
- **`<-t`, `const v, ok = <-t`, `for v in t` and `case v = <-t:`** receive, as from a channel, and
  wait for the next value of another tab, so they are allowed where `await` is.
- **Each topic is a subscription.** It listens from its first receive on and keeps what comes in
  order, without a limit, until it is received, so nothing is lost between two receives; a topic that
  only sends keeps nothing. Receivers of one topic share its values, as those of a channel do; two
  topics of the same name each get every value, a copy of their own. So two components that both
  need every value make a topic each.
- **`close(t)`** stops the topic: it listens and sends no more, `for v in t` ends after the values it
  has, and then `<-t` gives the zero value of `T` and `ok` is `false`. A send to a closed topic or
  a second `close` throws. A component that listens closes its topic when it is removed, with a
  `defer` in `mount`: `defer close(cart)`.
- **Copies:** the values go to other tabs as copies, so they are data, as the arguments of `go`
  are, and without channels: the id of a channel means something only to the workers of the tab
  that made it. Each tab checks its own program, so the tabs that share a name must agree on its
  type.
- **Threads:** a topic goes to a goroutine as its name, and there it is a topic of its own, a
  subscription of that worker; the worker hears the tabs and the tabs hear the worker. In Node,
  `BroadcastChannel` connects the threads of one process; a topic that listens keeps the program
  running until it is closed, as a `tick` does.
- `topic number` is not a `topic ?number`, as with channels. The zero value is `Topic.EMPTY`, a
  topic without a name: it is closed, a send to it goes nowhere, `close` does nothing, and
  receiving gives the zero value of `T` at once. A null `?topic T` turns its case of `select` off.
  A send to a topic is not a case of `select`, since it never waits. A topic that is never closed
  is a warning, as a channel is.
- **`topic` is a name elsewhere,** as `queue` is: it is a type only before the type of its values,
  `topic number`, and makes a topic only before `<T>(`.

### Channel and Topic

> **Experimental:** may change between releases; see the status at the top.

```go
const jobs = Channel.make(10, 0)       // chan<number>(10)
await Channel.send(jobs, 1)             // jobs <- 1
const n = await Channel.receive(jobs)   // <-jobs, but a ?number
Channel.close(jobs)                     // close(jobs)
let none chan string = Channel.EMPTY    // what `let none chan string` gives
```

```js
const jobs = $$channels.make(10, 0)
await $$channels.send(jobs, 1)
const n = await $$channels.receive(jobs)
$$channels.close(jobs)
let none = $$channels.EMPTY
```

`Channel` and `Topic` are predeclared objects with the functions that channels and topics compile
to, by name, for code that needs them as values: to pass `Channel.close` on, or to receive without
`await` in the same line. In JS they are `$$channels` and `$$topics` of the runtime, so a program
may declare names `Channel` and `Topic` of its own, which hide them.

- **`Channel`:** `EMPTY`; `make(size, zero)`, a channel with room for `size` values that gives
  `zero` after close; `send(ch, v)`, a Promise; `receive(ch)`, a Promise of a `?T`, which is the
  zero value after close and `null` from `EMPTY`; `close(ch)`; `range(ch)`, an async iterator of
  the values for `for await` of JS; `select(cases, hasDefault)`, what `select` compiles to;
  `try(ch, send, value)`, an operation that goes on at once or `null`; `fromStream(stream, size,
zero)`, `stream(ch)`, `after(ms)`, `tick(ms)`, `signal(...names)`, `done(abortSignal)` and
  `abortSignal(ch)`.
- **`Topic`:** `EMPTY`; `make(name, zero)`; `publish(t, v)`, which is `t <- v`; `listen(t)`, the
  `<-chan T` that the topic listens into from then on; `close(t)`.
- They do what the syntax does, without its checks: `topic<T>(name)` checks that the values can
  go to other tabs, and `Topic.make` does not.

## 6. Conditions and loops

### if

```go
if x > 0 {
    console.log("positive")
} else if x < 0 {
    console.log("negative")
} else {
    console.log("zero")
}
```

No parentheses around the condition, braces are required. The condition must be a `bool`: unlike
JS, there is no truthy/falsy. `if count {` is an error, write `if count > 0 {`, and instead of
`if user {` write `if user != null {`.

An object literal in the header of `if`, `for` or `switch` goes in parentheses, or its `{` would be
taken for the start of the block.

> **Experimental:** the initializer of `if` and `switch`; the rest of `if` is stable.

**An initializer** goes before the condition: a `const` or `let` declaration and `;`. Its
variables are seen in the condition and in every branch, `else` included, and not after the `if`,
so a value that only the `if` needs does not stay in the function:

```go
if const user, err = load(id); err != null {
    console.log(err.message)
} else if let age = user.age; age >= 18 {
    console.log(`${user.name}, ${age}`)
}
```

```js
{
  const [user, err] = load(id)
  if (err != null) {
    console.log(err.message)
  } else {
    let age = user.age
    if (age >= 18) {
      console.log(`${user.name}, ${age}`)
    }
  }
}
```

The condition narrows the variables, as any condition does: in `if const u = find(); u != null`,
`u` is not null in the branch. `switch` takes an initializer in the same way (see `switch`); the
`{if}` of markup does not: declare the value before the markup.

### for, the only loop

| Rook                               | JS                                                              |
| ---------------------------------- | --------------------------------------------------------------- |
| `for let i = 0; i < n; i++ { }`    | `for (let i = 0; i < n; i++) { }`                               |
| `for i in 0..n { }`                | `for (let i = 0, $$end = n; i < $$end; i++) { }`                |
| `for x in items { }`               | `for (const x of items) { }`                                    |
| `for i, x in items { }` (an array) | `for (let i = 0; i < items.length; i++) { const x = items[i] }` |
| `for k, v in scores { }` (a Map)   | `for (const [k, v] of scores.entries()) { }`                    |
| `for v in scores { }` (a Map)      | `for (const v of scores.values()) { }`                          |
| `for v in seq { }` (an iterator)   | `for (const v of seq()) { }`                                    |
| `for line in lines { }` (async)    | `for await (const line of lines) { }`                           |
| `for cond { }`                     | `while (cond) { }`                                              |
| `for { }`                          | `while (true) { }`                                              |

An array or a typed array with an index goes over its indexes, which is faster than over the pairs
of `entries()`: the array is read once, as `entries()` would read it, so a loop that assigns the
variable of the array goes on over the old one. Without the index, `for _, x in items`, it is
`for...of`.

**A range,** `for i in 0..n`, goes over the numbers from the first up to the second, without it:
`0..3` gives 0, 1 and 2, and `5..2` nothing. Both ends are numbers and are computed once, before the
loop: a loop that changes `n` goes on to the old end. The variable is a number that the
body cannot assign, as any variable of `for ... in`. A range is written only after `in`, with one
variable (`for i, x in 0..n` is an error), and not with `go for`, which goes over an array. In
`{for}` of markup it is the array of the numbers, `$$numbers(0, n)`.

`for x in items` goes over the **values**, like `for...of` in JS or `for x in` in Python and Rust,
not over the keys like `for...in` in JS. One variable gets the value, and two get the index and the value.

- **Besides arrays and strings,** `for` goes over what the lib files make iterable (with
  `[Symbol.iterator]()`): a `Set`, a typed array, a `NodeList`, an iterator. Two variables need
  positions or keys: a typed array and a `NodeList` give the index and the value, as an array does;
  a `Set` has no keys.
- **A string** gives its characters, as `for...of` does: a character is a code point, so `😀` is
  one. With two variables, `for i, c in s`, `i` is the number of the character, not its index in
  the UTF-16 string: the loop compiles to `Array.from(s).entries()`.
- **A Map** gives its keys and values: `for name, score in scores`. One variable
  gets the values, as with an array, and compiles to `scores.values()`. A value whose type is not
  known (`any`) is tested at runtime, so that a Map gives its values there too; code built with
  `--no-check` loops with `for...of` as it is.
- **A typed array** is indexed as an array is: `data[i]` reads and writes a number, and it can go
  where an `ArrayLike<number>` is expected, as in `Array.from(data)`.
- **An async iterable,** whose values come from `[Symbol.asyncIterator]()` of its `.d.ts`, is gone
  over with `for await` of JS: a stream of Node (`for chunk in request`), the lines of `readline`
  (`for line in createInterface({ input })`), a `ReadableStream` with `@types/node`, the cursor of
  a database. Each value waits for its Promise, as the values of a channel do, so the loop is
  allowed only where `await` is; it has no keys. `break` and `return` close the iterator, as they
  do in JS. A type that is iterable at once too goes over at once.

`break` and `continue` work as usual; to leave a loop around the one they are in, give it a label
(see "Labels").

### Iterators

```go
func count(n number) func(yield func(number) bool) {
    return func(yield func(number) bool) {
        defer console.log("done")
        for let i = 0; i < n; i++ {
            if !yield(i) {
                return
            }
        }
    }
}

for i in count(10) {
    if i == 3 {
        break
    }
}
const firstThree = count(1_000_000)().take(3).toArray()
```

```js
function count(n) {
  return function* () {
    try {
      for (let i = 0; i < n; i++) {
        yield i
      }
    } finally {
      console.log('done')
    }
  }
}

for (const i of count(10)()) {
  if (i === 3) {
    break
  }
}
const firstThree = count(1_000_000)().take(3).toArray()
```

An iterator is a function whose one parameter is named `yield`:
`func(yield func(T) bool)` gives values of `T`, and `func(yield func(K, V) bool)` gives pairs. It
calls `yield(v)` for each value; `for v in seq` goes over them and `for k, v in seq` over the pairs,
where one variable gets the second of a pair, as with a Map.

- **The name makes the type:** `func(yield func(T) bool)` is an iterator, and `func(func(T) bool)`
  a function that takes a callback; neither goes where the other is expected. A function type may
  name its parameters.
- **It compiles to a JS generator** (`function*`): `yield(v)` becomes `yield v`, and
  `yield(k, v)` becomes `yield [k, v]`. `if !yield(v) { return }`, the way an iterator stops,
  becomes `yield v`: when the loop stops, with `break`, `return` or an exception, JS closes the
  generator where it yields, so the iterator returns there and its `defer`s run. For the same
  reason a `yield(v)` used as a value is always `true`.
- **A lazy JS iterator:** `seq()`, a call without arguments, gives the generator, with the helpers
  of iterators: `seq().filter(f).take(5).toArray()`. JS code goes over it with
  `for (const v of seq())`, and declarations for TypeScript give it as `() => Generator<T>`.
  Calling an iterator with a function is an error.
- **What a generator cannot do:** `yield` is called only in the body of the iterator itself, not
  in a function inside it (`items.forEach(x => yield(x))` is an error: loop with `for` there), and
  it is not passed on or kept. An iterator is written with `func`: a declaration, a literal or a
  method, not an arrow function. It is not async, and it returns nothing.
- `for` over an iterator whose type is not known (`any`) calls it at runtime.

### switch

```go
switch cmd {
case "start", "run":
    start()
case "stop":
    stop()
default:
    console.log("unknown command")
}
```

```js
switch (cmd) {
  case 'start':
  case 'run':
    start()
    break
  case 'stop':
    stop()
    break
  default:
    console.log('unknown command')
}
```

Every `case` ends with an implicit `break`; several values are separated by commas.

`switch` without an expression replaces a long chain of `if`s:

```go
switch {
case score >= 90:
    grade = "A"
case score >= 75:
    grade = "B"
default:
    grade = "C"
}
```

```js
if (score >= 90) {
  grade = 'A'
} else if (score >= 75) {
  grade = 'B'
} else {
  grade = 'C'
}
```

`switch` takes an initializer as `if` does, `switch const kind = node.kind; kind { ... }`, also
without an expression: `switch const n = items.length; { case n > 10: ... }`.

### Labels

> **Experimental:** may change between releases; see the status at the top.

A label before `for`, `switch` or `select` names the statement for `break` and `continue` inside
nested loops:

```go
outer: for row in grid {
    for v in row {
        if v < 0 {
            continue outer                 // the next row
        }
        if v == target {
            console.log("found")
            break outer                    // both loops
        }
    }
}
```

```js
outer: for (const row of grid) {
  for (const v of row) {
    if (v < 0) {
      continue outer
    }
    if (v === target) {
      console.log('found')
      break outer
    }
  }
}
```

- **`break outer`** leaves the loop, the `switch` or the `select` labeled `outer`, and
  **`continue outer`** goes to the next iteration of the loop labeled so: a `switch` or a `select`
  has no iterations to go to.
- **Where labels are seen:** in the statement they label, not in the functions inside it, and not in
  the body of `go for`, whose parts run in workers; `go for` itself has no label for that reason.
- **Label rules:** a label that no `break` or `continue` uses is an error, and so is a label
  that an enclosing statement already has. Other statements, such as `if` or a block, have no
  labels.
- `outer:` can stand on its own line before the loop.

## 7. Errors

Expected errors (wrong input, a file not found) are returned as the last value, of type `error`:

```go
func parsePort(s string) (number, error) {
    const n = Number(s)
    if Number.isNaN(n) || n < 1 || n > 65535 {
        return 0, error(`invalid port: ${s}`)
    }
    return n, null
}

const port, err = parsePort(input)
if err != null {
    console.error(err.message)       // inside the if, err is an Error, not null
}
```

```js
function parsePort(s) {
  const n = Number(s)
  if (Number.isNaN(n) || n < 1 || n > 65535) {
    return [0, new Error(`invalid port: ${s}`)]
  }
  return [n, null]
}

const [port, err] = parsePort(input)
if (err != null) {
  console.error(err.message)
}
```

`error(msg)` creates `new Error(msg)`. `error(msg, err)` wraps an error, as `fmt.Errorf("%w")`
does in Go: its message ends with that of `err`, and `cause` is `err` itself:

```go
const name, err = find(id)
if err != null {
    return "", error("load user", err)  // "load user: no user 7"
}
```

```js
return ['', $$wrap('load user', err)] // new Error("load user: no user 7", { cause: err })
```

The error to wrap cannot be `null`: it is checked first, as here. An exception caught with
`catch e`, which is `any`, is wrapped too, and a value that is not an `Error` gives its text.

Errors created by the Rook runtime have a **RookError**, **RookTypeError**, or
**RookRangeError** label. For example, an out-of-range conversion throws a
`RookRangeError: value is outside the range of int32`. In JavaScript, import
`RookError` from `rooklang/runtime` to test for all three with
`err instanceof RookError`. The specific categories also satisfy `instanceof TypeError`
or `instanceof RangeError`, respectively. Rook preserves these categories and the stack
when it sends an error between workers. Program errors created with `error(...)` and
JavaScript exceptions keep their own categories.

### A value or an error

Together with an error, a function may return `null` in place of any value before it: a class has
no zero value, and `(User, error)` says that the value is `null` only when there is an error.

```go
func loadUser(id number) (User, error) {
    const data, err = readFile(`users/${id}.json`)
    if err != null {
        return null, err             // err is an Error here, not null
    }
    return new User(JSON.parse(data)), null
}

const user, err = loadUser(id)
console.log(user.name)               // error: "user" may be null until "err" is checked
if err != null {
    return
}
console.log(user.name)               // err is null, so user is a User
```

- `return null, err` needs an error that is not null: `return null, null` is an error, and so is an
  `err` that has not been checked.
- After `const user, err = loadUser(id)` the value has the type `?User`; once `err` is found to be
  `null` (`if err != null { return }`, `if err == null { ... }`), it is a `User`. This works for
  `const` only: variables of `let` may be assigned apart. With `const user, _ = ...` the value
  stays `?User`.
- Where the value may be `null` without an error too, the result is nullable: `(?User, error)`, and
  the value is checked by itself.
- The same holds for several values, `(A, B, error)`, and for numbers and strings: `(number, error)`
  may return `null, err` as well as `0, err`.
- Nothing changes at runtime. In the `.d.ts` the result is `[User, null] | [null, Error]`, which
  TypeScript narrows the same way.

Exceptions remain for JS code that throws and for real emergencies:

```go
let config any
try {
    config = JSON.parse(text)
} catch e {
    console.error("bad config:", e)
} finally {
    console.log("done")
}

throw error("unreachable")
```

`catch` is written without parentheses, and `e` has the type `any`.

### try

> **Experimental:** may change between releases; see the status at the top.

```go
import { readFileSync, writeFileSync } from "node:fs"

const text, err = try readFileSync("config.json", "utf8")
if err != null {
    console.error("no config:", err.message)
    return
}
const config, parseErr = try JSON.parse(text)
const response, fetchErr = try await fetch(url)
const saveErr = try writeFileSync("out.txt", text)  // it gives nothing, so only the error
```

```js
const [text, err] = $$catch(() => readFileSync('config.json', 'utf8'))
// ...
const [config, parseErr] = $$catch(() => JSON.parse(text))
const [response, fetchErr] = await $$catchAsync(async () => await fetch(url))
const saveErr = $$catch(() => writeFileSync('out.txt', text), 0)
```

JS code reports errors by throwing them; `try expr` turns what the expression throws into the error
of `(T, error)`, the way Rook code returns errors.

- **What it catches:** everything thrown in the expression after `try`, as a `try { }` around it
  would: `try JSON.parse(readFileSync(path, "utf8"))` catches the errors of both calls. With
  `await` in it, a rejected Promise as well: `try await fetch(url)`. A thrown value that is not an
  `Error`, `throw "empty"`, becomes `new Error("empty")`.
- **What it gives:** `(T, error)` for an expression of type `T`, and the value is `null` with an
  error, as in "A value or an error": `config` may be `null` until `parseErr` is checked. An
  expression that gives nothing, or only an `error`, gives the error alone. Of `(User, error)` it
  gives the same `(User, error)`: an exception is one more way to get the error. After several
  values without an error, the error is added.
- **Where:** `try` takes the whole expression after it, as `return` does, and gives values to
  unpack, so it stands where a call with several results does: `const v, err = try ...`,
  `v, err = try ...`, `return try ...`. As a statement it would drop the error, which is a compile
  error: `try { } catch e { }` is for blocks of code.
- In JS the expression is a function that the runtime calls inside `try`/`catch`, and an async one
  if the expression waits. So `yield` of an iterator cannot be inside `try`.

### decode

> **Experimental:** may change between releases; see the status at the top.

```go
interface User {
    name string
    age number
    role "admin" | "user"
    boss ?User                       // may be missing or null
}

const user, err = decode<User>(await request.text())
if err != null {
    console.error(err.message)       // decode User: age: expected number, got "42"
    return
}
console.log(user.name)               // err is null, so user is a User
```

```js
const $$typeUser = $$type('User', () => ({
  name: 'string',
  age: 'number',
  role: { literal: ['admin', 'user'] },
  boss: { nullable: $$typeUser },
}))

const [user, err] = $$decodeJson(await request.text(), $$typeUser)
```

The types are erased, so a value from outside, the body of a request or a file, has the type that
the program says it has, and nothing checks it. `decode<T>(x)` checks it when the program runs: the
compiler writes the type `T` into the JS as data, and the runtime checks the value against it. The
result is `(T, error)`, as in section 7: `user` may be `null` until `err` is checked.

- **What it takes:** JSON text, if the argument is a `string`: it is parsed, then checked; or a
  value from JS with type `unknown` or `any`, such as `JSON.parse(s)`: it is only
  checked. `decode<number>(params.get("page") ?? "1")` reads a number from the text. Other types
  are an error, since their values are checked already; a `?string` is checked for `null` first.
- **What it gives:** the value itself, as it is, when it fits: fields that `T` does not have stay in
  it, and nothing is copied. A field of `T` that is missing is an error, unless it is nullable
  (`boss ?User`) or `any`. Only the own fields of an object count.
- **The error** says where the value does not fit: `decode User: tags[1]: expected string, got 42`,
  `decode User: name: missing`, `decode User: invalid JSON: ...`. Of a union, the member that the
  value fits deepest is reported, and of those the one whose tag fits: `{ kind: "circle", r: "2" }`
  of `Circle | Square` gives `r: expected number, got "2"`, and `{ kind: "square" }` gives
  `side: missing`. A tag that fits no member gives all of them:
  `kind: expected "circle" | "square", got "oval"`.
- **Which types:** what JSON holds: `number`, `string`, `bool`, literal types, `?T`, arrays, unions,
  interfaces and object types without methods, generic ones with their arguments (`Box<number>`),
  and types that refer to themselves (`interface Tree { children Tree[] }`). A class, `Date`,
  `Map`, `bigint`, `byte[]`, a function or a channel is a compile error that says what to decode
  instead. A type parameter of a `func` is the type of each call, as for `make(T)` (section 3,
  "make"); one of a class or a method is an error.
- An object type is a constant of the module, `$$typeUser`, so the fields of each call are not
  written again. With `rook build --no-check`, without the types, `decode` parses a string and
  checks nothing.
- `decode` is a name elsewhere, as `topic` is: it decodes only before `<T>(`.

`unknown` is the type of a value that needs checking. `JSON.parse` returns it, and
`unknown` in TypeScript declarations keeps that type in Rook. Any value fits `unknown`.
To access a member, call the value or assign it to a narrower type, use a check such as
`typeof value == "string"` or `decode<T>(value)`. An explicit assertion `as T` is erased
by the compiler.

## 8. Classes

Classes as in JS and TypeScript, with Rook types. Methods are declared without `func`, like
methods of JS classes.

```go
class User {
    name string
    private age number             // the zero value: 0
    tags string[]                  // the zero value: []
    static count = 0

    constructor(name string, age number) {
        this.name = name
        this.age = age
        User.count++
    }

    greet() string {
        return `Hi, I'm ${this.name}`
    }

    isAdult() bool {
        return this.age >= 18
    }
}

class Admin extends User {
    protected level number

    constructor(name string, age, level number) {
        super(name, age)
        this.level = level
    }

    greet() string {
        return `${super.greet()} (admin)`
    }
}

const ann = new User("Ann", 30)
```

```js
class User {
  name = ''
  age = 0
  tags = []
  static count = 0

  constructor(name, age) {
    this.name = name
    this.age = age
    User.count++
  }

  greet() {
    return `Hi, I'm ${this.name}`
  }

  isAdult() {
    return this.age >= 18
  }
}
```

- `private`, `protected` and `public` (the default) are checked only by the compiler, as in
  TypeScript. They do not get into JS, so JS code can reach the fields.
- Visibility is set by modifiers, not by the case of the first letter.
- Fields are reached through `this` inside methods, as in JS.
- Methods can return several values.
- A field without a value gets the zero value of its type. If the type has none (a class, an
  interface, a function), the field must be assigned in the constructor.

### Getters, setters and readonly fields

> **Experimental:** may change between releases; see the status at the top.

```go
class Circle {
    readonly center Point
    private r number

    constructor(center Point, r number) {
        this.center = center
        this.r = r
    }

    get area() number {
        return Math.PI * this.r ** 2
    }

    set area(value number) {
        this.r = Math.sqrt(value / Math.PI)
    }

    get diameter() number {
        return this.r * 2
    }
}

c.area = 10                                // the setter
c.diameter = 4                             // an error: a getter without a setter
c.center = origin                          // an error: readonly
```

- **Getters and setters** are written as in JS, `get name() T` and `set name(v T)`, and compile to
  the same. They make one member of the class: it is read and assigned as a field, `c.area`. A
  getter takes nothing and returns one value, a setter takes one value; when both are declared,
  they have one type. A getter alone cannot be assigned, a setter alone cannot be read.
- **A field and an accessor of a base class do not override each other:** in JS a field is set on
  each instance and would hide the getter of the prototype, so a getter where the base has a field,
  or a field where it has a getter, is an error.
- **`readonly`** fields are assigned only by their value or in the constructor of their class,
  `this.center = center`, as in TypeScript. Like visibility, it is checked by the compiler only and
  does not get into JS.

### Properties of constructor parameters

> **Experimental:** may change between releases; see the status at the top.

A parameter of a constructor with `public`, `protected`, `private` or `readonly` is a field too,
which the constructor assigns first, as in TypeScript:

```go
class User {
    constructor(readonly id string, private name string) { }
}
```

```js
class User {
  constructor(id, name) {
    this.id = id
    this.name = name
  }
}
```

In a derived class the fields are assigned right after `super(...)`. `readonly` alone makes a
public field; elsewhere than in a constructor the modifiers are an error.

### Abstract classes

> **Experimental:** may change between releases; see the status at the top.

```go
abstract class Shape {
    abstract area() number

    describe() string {
        return `area: ${this.area()}`
    }
}

class Square extends Shape {
    constructor(private side number) {
        super()
    }

    area() number {
        return this.side ** 2
    }
}

const s Shape = new Square(2)              // new Shape() is an error
```

- An **abstract class** has no instances of its own: `new Shape()` is an error, and its subclasses
  make them. It is an ordinary class in JS.
- An **abstract method** has no body; it does not get into JS. A class that is not abstract
  implements the abstract methods of its bases, and only an abstract class declares them.
  Getters and setters can be abstract too, `abstract get name() string`, fields cannot.
- An abstract method is not `private`, which the subclasses that implement it could not see, nor
  `static`, and `super.area()` cannot call it.
- `abstract` is a name elsewhere: a keyword only before `class` and in a class.

### Structures

Use `struct` for data that goroutines share. `Totals{}` initializes
a named structure before its first thread crossing. A structure has fields and
methods, including async methods. The anonymous expression `struct{ ... }`
accepts fields, initializers written with `:`, and methods. A local anonymous structure
captured by `go` or `go for` can also share its fields. For supported instance methods,
the compiler emits a worker factory and passes ordinary external captures as copies through
`$$go`. The receiver's fields remain shared. See [shared structures in goroutines](#shared-structures-in-goroutines) for how typed
channels carry shared instances.

Scalar `int` accepts safe JavaScript integers and `int32` accepts integers
from −2³¹ through 2³¹−1. Both are JavaScript numbers. Literal arguments are
checked by the compiler. For a dynamic `number`, use `value as int` or
`value as int32`. The conversion throws `RangeError` outside the range.

**Checked arithmetic.** The operators `+`, `-`, `*`, `/`, `%` and `**` preserve the type of
two `int32` or two `int` operands. Mixing `int32` with `int` produces `int`. Unary `+`
and `-` preserve the integer type. An integer literal in the other operand's range
takes its type on either side, as in `x - 1`, `2 * x` and `x + -3`. Two ordinary
numeric literals, a mix with `number`, a fractional literal or an out-of-range literal
produce `number`. For fractional division, widen an operand first with
`const n number = x`, then compute `n / 2`.

Each intermediate result is checked before writing, even when later used as a `number`.
Overflow, a fraction, infinity and NaN raise `RookRangeError` (a subclass of `RangeError`).
Thus `x / 2` fails for odd `x`, as do division and remainder by zero. There is no rounding
or wraparound. The operators `+=`, `-=`, `*=`, `/=`, `%=`, `**=`, `++` and `--` check before
updating a variable, field or element. The receiver and index are evaluated once.
In `items[i++]` the old value of `i` supplies the index. Elements of the typed array
`int32[]` still have type `number`.

**Receiving the error.** A standalone assignment can take a second target for the
error of a checked arithmetic expression.

```go
struct Reading {
    sensor string
    raw int32
    calibrated int32 = 0

    calibrate(offset int32) {
        calibrated, err = raw + offset
        if err instanceof RangeError {
            console.log(err.message)
        }
    }
}
```

On success the field receives the result and `err` receives `null`. A `RookRangeError`
on the right skips the first write and goes to `err`. Other exceptions propagate
normally. Side effects of evaluation remain. The first target must exist. An unbound
second name introduces a local variable of type `error` for the rest of the block.
An existing mutable variable is reused. For arbitrary expressions use
`const value, err = try expression`.

```go
export struct Totals {
    private count = 0
    private sum = 0
    private mu rwMutex

    async add(value number) {
        await mu.mute()
        defer mu.unmute()
        count++
        sum += value
    }

    async snapshot() string {
        await mu.readMute()
        defer mu.readUnmute()
        return Struct.toString(this)
    }
}

async func accumulate(totals Totals, batch number[]) {
    for value in batch {
        await totals.add(value)
    }
}

const totals = Totals{}
const first = go accumulate(totals, [10, 20])
const second = go accumulate(totals, [30, 40])
await Promise.all([first, second])
console.log(await totals.snapshot())
```

After ordinary name lookup, a structure or class method can refer to an instance
field without `this`. Use `this.count` to select the field when names overlap.
The compiler checks `private`, and the field retains its ordinary JS name.
Other modules can initialize public fields in a literal.

`export struct Totals` also exports a function under the same name in JS.
`Totals({})` creates a new local instance. The TypeScript
declaration contains the instance type and the factory signature. Re-exports
carry both.

A postfix update can appear in an index, as in `items[count++] = item`. For a
local structure array, `make(Product[], 25)` starts with length zero and
requests initial capacity. The JavaScript engine controls the reserved storage.

A structure creates a fresh unlocked `rwMutex`, `rMutex`, or `wMutex` when its initializer omits the
field. Use `mute()` and `unmute()`
for a write lock, or `readMute()` and `readUnmute()` for a read lock. Put the
release in a `defer` after successful acquisition. A synchronous acquisition
fails immediately if the lock is busy. In an async function or method,
`await mu.mute()` or `await mu.readMute()` waits for its turn.

`rwMutex.read` and `rwMutex.write` expose the same lock as an `rMutex` and
`wMutex`, respectively. Both types use `mute()` and `unmute()`, with
`await lock.mute()` for an acquisition that may wait. `make(rMutex)` creates an
independent lock that multiple readers can hold. `make(wMutex)` creates an
independent exclusive lock. Use views of the same `rwMutex` when readers and
writers need to coordinate access to one resource.

The predeclared `Struct` object converts named and anonymous structures.
`Struct.toObject(value)` copies the data into an ordinary JS object, recursively copying
nested structures, plain objects and arrays. It omits inherited methods and
`rwMutex` fields. `Struct.toString(value)` represents these data as compact JSON, writes
bigints as strings such as `"10n"`, and marks cycles as `"[Circular]"`.

### Shared structures in goroutines

The behavior described here is stable in 1.x.

A named structure automatically becomes shared when it first crosses a named
`go` call as a direct argument or as its sole result. Existing references to
that structure see its changes. If the function returns the argument it
received, the caller gets the same instance. Use `await go` to wait for the
updates to finish.

Supported fields include numbers, UTF-8 strings, booleans,
string literal unions, dense arrays, and nested records of those fields.
The named structure factories must be in scope. In `go for`, the elements
of an ordinary structure array become shared. A replacement through the loop
index is written back when the corresponding chunk finishes.

The runtime synchronizes each individual read or write. Acquire the shared
`rwMutex` for a compound operation such as adding a product and changing
its count. A synchronous acquisition of a busy lock throws. In an async
method, use `await mu.mute()` or `await mu.readMute()`. The lock must be
free when an instance first becomes shared.

Structures that stay in one thread need no codec or shared memory. If
`SharedArrayBuffer` is unavailable, the runtime emits a `WARNING` once
and runs operations on those structures in their owning thread. Function
literals also share structures passed directly or captured from local scope.
A typed structure channel passed through `go` can carry shared handles to the same
instances.

### data class

> **Experimental:** may change between releases; see the status at the top.

```go
data class Point {
    x, y number

    constructor(x, y number) {
        this.x = x
        this.y = y
    }

    length() number {
        return Math.hypot(this.x, this.y)
    }
}

func far(p Point) bool {
    return p.length() > 10             // the copy in the worker has the methods
}

const ok = await go far(new Point(6, 8))
```

```js
class Point {
  // ...
}
$$dataClass(Point, 'Point:5d1f0a2c')
```

A goroutine gets copies of its arguments, and a copy made by `postMessage` has the data of a value
but not its class. `data class` marks a class whose instances go to other threads with their class:
as arguments and results of `go`, through channels, inside arrays and objects.

- **Its fields are data,** as the arguments of `go` are: numbers, strings, arrays, objects of
  interfaces, other data classes, channels. A field of a function type is a compile error; methods
  are the class's, not the instance's, so they are fine.
- **It extends only a data class,** whose fields go with it; a subclass is marked too,
  `data class Admin extends User`, and one that is not is an ordinary class, whose instances
  cannot go to a goroutine. A data class cannot extend a class of JS.
- **How:** the module registers the class with the runtime, `$$dataClass(Point, id)`, with an id of
  its name and a hash of its code, the same in the module and in its worker module, which has a
  copy of the class. The thread that sends lists the instances in the copy, and the one that gets
  it gives them their class again (`Object.setPrototypeOf`). The worker module has the data classes
  of its module and imports those of other modules, also those used there only as types.
- **Not to other tabs:** a topic is a compile error for a data class, since another tab may not
  have its code; send an object of an interface.
- `data` is a name elsewhere: it is a keyword only before `class`.

## 9. Interfaces

An interface describes the shape of a value: its fields and methods. As in TS, it exists only at
compile time.

```go
interface Shape {
    name string
    area() number
}

interface Point {
    x, y number
    label ?string                  // an optional field: it may be left out
}

class Circle implements Shape {
    name = "circle"
    r number

    constructor(r number) {
        this.r = r
    }

    area() number {
        return Math.PI * this.r ** 2
    }
}

func describe(s Shape) string {
    return `${s.name}: ${s.area()}`
}

describe(new Circle(2))               // the class fits Shape
const p Point = { x: 1, y: 2 }        // the object literal fits Point
```

`implements` is optional: a class fits an interface if it has the needed fields and methods.
`implements` just asks the compiler to check that where the class is declared.

## 10. Modules

```go
import { readFileSync, writeFileSync as write } from "node:fs"
import * as path from "node:path"
import express from "express"
import "./setup.rk"

export func greet(name string) string {
    return `Hello, ${name}`
}
export const VERSION = "0.1.0"
export class User { ... }
export interface Point {
    x, y number
}
```

Imports and exports become ES modules one to one; `export interface` and `export type` disappear at
compile time.

- A name used only as a type (an imported interface, for example) is removed from the `import`:
  there is no such value at runtime.
- `rook build main.rk` writes `main.js` (and `main.d.ts`, see below) next to the source and
  compiles every `.rk` file it imports the same way. In imports, `.rk` is replaced with
  `.js`: `"./geom.rk"` → `"./geom.js"`. `rook build src/` builds every `.rk` file of a
  folder, and `--out-dir build/` puts the `.js` files into a separate folder with the same
  structure. If any file has errors, no file is written.
- `rook run` compiles the imported `.rk` files on the fly.
- `export { Row, Rows } from "./rows.rk"` and `export * from "./rows.rk"` pass on names of another
  module, as in JS, for a module that gathers the public API of a folder (`index.rk`). The names
  are not declared in the module itself. Types, components, decorators and state go with what they
  need; a component or a decorator keeps its name. A component is exported by its name, so
  `export const Rows = Inner` of a component without a type is an error that shows this form.
- Imports and re-exports can name a directory with an `index.rk`. For example, `import { Button } from "./ui"`
  reads `./ui/index.rk`, and `export * from "/some/folder"` reads `some/folder/index.rk` from the
  nearest package root. Without a `package.json`, the root is the importing file's directory.
  Aliases can name directories too. `rook build` writes the explicit path to `index.js` in JS and declarations.
- Besides relative paths, `.rk` modules are found by the aliases that Vite and TypeScript know:
  subpath imports of `package.json`, `"imports": { "#ui/*": "./src/ui/*" }`, and the `paths` of
  `tsconfig.json`, `"@/*": ["./src/*"]`. Their imports are typed, and `rook build` writes them with
  `.js`: `"#ui/button.rk"` → `"#ui/button.js"`.
- A package import such as `import { pixijs, Canvas } from "rook-pixi"` reads
  a Rook module when the public root export `"."` points to `./index.rk`.
  Packages with a JS entry still use TypeScript declarations. Use the Rook
  plugin in Vite to bundle an app that imports a package's Rook sources.
- For `@demo/ui/index.rk`, after aliases, Rook looks up the package from the importing file
  and selects the public subpath from `exports`. It supports exact keys and `*` patterns,
  with `import`, `node`, `node-addons` and `default` conditions in declaration order. The target
  must be a `.rk` file inside the package. Types and components come from the sources, including
  re-exports. `rook build` preserves the package specifier in JS. Use Vite with the Rook plugin
  to bundle CSS. `--explain` shows the resolved path and type source.

### The runtime

```go
const jobs = chan<number>(10)
jobs <- 1
```

```js
import { $$channels } from 'rooklang/runtime'

const jobs = $$channels.make(10, 0)
await $$channels.send(jobs, 1)
```

What the code cannot do with JS alone, such as channels, goroutines, queues, `defer` inside a loop
and the blocks of markup, is done by functions of a small library, the runtime: `rooklang/runtime`
in the package. A module imports the ones its code uses, by their names, which start with `$$`
like all names of generated code; a module that needs none imports nothing. After `$$` they start
with a small letter (`$$channels`, `$$deque`), and the functions of components with a capital one
(`$$Card`), so a component may have any name.

- **One runtime for all modules:** a channel or a queue that one module makes works the same in
  another, which imports the same runtime. Each thread has its own copy; what threads share goes
  through messages (see "Goroutines").
- **`rooklang` is a dependency of the project:** the code that `rook build` writes imports the
  runtime when it runs, so `npm install rooklang` installs it as a dependency, not only for the
  build. Vite puts the runtime into the bundle, and `rook run` takes the runtime of the compiler,
  wherever the program is.
- **What is the module's own** stays in it: the start of its workers, whose URL a bundler needs to
  see there (`$$startWorker`), the `$$go` that passes it to the runtime, and the CSS of its
  components (`$$styles`).
- **Inline:** `compile(source, { runtime: "inline" })` puts the parts of the runtime that the code
  uses into the module, for code that runs without imports; the playground of the site runs its
  programs so, while its JavaScript tab shows the code with the import.

### Types from TypeScript

The types of imports that are not `.rk` modules come from TypeScript declarations: packages with
`types` in `package.json` or with `@types/*`, `.ts` files and Node modules (`node:fs`, `node:http`
from `@types/node`). The `typescript` package reads them during type checking, along with the
standard library. A module without declarations, such as a JS file without a `.d.ts`, stays `any`.

The next check in a running Node process reads changes to declarations, including declarations
reached through other imports. Rook uses the nearest `tsconfig.json` for `paths`, `baseUrl`,
`types` and `typeRoots`, including settings inherited through `extends`. When these settings
change, subsequent checks use the updated type environment.

```go
import { readFileSync } from "node:fs"
import { createServer, IncomingMessage, ServerResponse } from "node:http"

const text = readFileSync("a.txt", "utf8")      // string
const bytes = readFileSync("a.txt")             // Buffer

func handle(request IncomingMessage, response ServerResponse) {
    const url string = request.url              // error: url may be null (?string)
}
```

How TypeScript types become Rook types:

| TypeScript                                      | Rook                                            |
| ----------------------------------------------- | ----------------------------------------------- |
| `boolean`, `string`, `number`, literals, unions | `bool`, `string`, `number`, literals, unions    |
| `T \| undefined`, `T \| null`, `x?: T`          | `?T`                                            |
| `T[]`, `Array<T>`; a tuple `[A, B]`             | `T[]`; `(A \| B)[]`                             |
| `void` as a result                              | a function without a result                     |
| an interface, an object type, an intersection   | an interface                                    |
| a class                                         | a class: `new`, `extends`, `instanceof`         |
| `Box<T>`, `function first<T>(...)`              | generics: `Box<T>`, inferred type arguments     |
| overloads                                       | a call picks the first signature that fits      |
| `enum`                                          | a union of literals                             |
| `[key: string]: T`                              | unknown members have the type `T`               |
| `bigint`; `Uint8Array`, `Float64Array`, ...     | `bigint`; `byte[]`, `float64[]`, the same types |
| `unknown`                                       | `unknown`                                       |
| `object`, `symbol`                              | `any`                                           |
| conditional and mapped types TS did not reduce  | `any`                                           |

- `import x from "pkg"` is the default export; for modules with `export =` it is the value itself,
  and named imports are its properties: `import { join } from "node:path"`.
- A type parameter with a default may be left out: `Buffer` is `Buffer<ArrayBufferLike>`. Such a
  class can be extended: `class Bus extends EventEmitter`.
- Constraints of type parameters from a `.d.ts` are not checked.
- `Iterable<T>` takes what `for` goes over at once, with values of `T`: an array, a string, a `Set`,
  a typed array; `Array.from(new Set([1]))` is a `number[]`. An array is not an `IterableIterator`
  or an `AsyncIterable`, as in TypeScript.
- A tuple `[K, V]` is a `(K | V)[]`, but a call infers `K` and `V` by position, from an array literal
  or another tuple: `new Map([["a", 1]])` is a `Map<string, number>`, and
  `new Map(Object.entries(prices))` a `Map<string, number>` too.
- Types cannot reach a type inside a namespace (`http.Server`): it is imported by name.
- The playground on the site works in the browser without the `typescript` package, so such imports
  are `any` there.

### Declarations for TypeScript

`rook build` with type checking writes a `.d.ts` next to each `.js`, so TypeScript code imports a
Rook module with types. With `--no-check` there are no declarations: without checking, the
types are unknown.

Vite and webpack emit `.d.rk.ts` files into the build output directory, preserving paths from the
project root or webpack context. TypeScript uses `allowArbitraryExtensions` for `.rk` imports and
`rootDirs` to match source paths to declarations in the output directory.

```go
export type Filter "all" | "active" | "done"

export func divide(a, b number) (number, error) { ... }

export class Stack<T> {
    private items T[]
    push(item T) { ... }
    pop() ?T { ... }
}
```

```ts
export type Filter = 'all' | 'active' | 'done'
export declare function divide(a: number, b: number): [number, Error | null]
export declare class Stack<T> {
  private items
  push(item: T): void
  pop(): T | null
}
```

- `bool` → `boolean`, `?T` → `T | null`, `error` → `Error | null`, `T[]` → `T[]`; a field of type
  `?T` may be left out: `note?: string | null`.
- Several results → a tuple `[A, B]`: in JS, too, the function returns an array.
- Parameter names come from the code and types from the checking, so inferred types
  (`const n = 1`) get into the declarations too.
- Interfaces, `type`s and classes are declared even when not exported: exported functions may use
  them. Components do not exist in JS, nor in the declarations; a value of type `comp(title string)`
  is the function of a component, `(title: string) => [Node, ...unknown[]]`.
- Imports are repeated with `.js` instead of `.rk`, so that the imported names can be used in
  types.

### Source maps

`rook build` writes a source map next to each `.js`, `app.js.map` (and `app.worker.js.map` for the
worker module), and the `.js` ends with `//# sourceMappingURL=app.js.map`: stack traces in Node
(`node --enable-source-maps`) and in browsers, and debuggers, show the lines of `app.rk`.
`--no-source-map` writes none. `rook run` puts the map into the code it runs and runs it with
`--enable-source-maps`, so the stack trace of an exception, in a goroutine too, points to the `.rk`
file. The Vite plugin gives Vite the map of each module.

- Each statement maps to where it starts in the source; a line of the JS without a statement of its
  own, as the `}` of a block, goes with the statement before it. The map has the source in it
  (`sourcesContent`).
- Imports are not mapped, nor the code of components inlined from other modules: its places are in
  their files.

### Debugging goroutines

On Node, `rook run` tracks pending channel operations. If the program is waiting on channels
and its event loops are idle, it exits with status 1 and reports the wait sites in the `.rk`
sources. Timers and I/O can still make progress while the check waits. With `--trace` an exit
also prints the goroutines that remain live. Worker names come from the functions of `go`.

### Markup

**Markup and components are off by default,** so that Rook can be the language of the logic
of an app whose views are in React, Svelte or Vue. A package turns them on in its `package.json`:

```json
{ "rook": { "markup": true } }
```

`"markup": "html"` makes markup strings of HTML and components those of a server, which return
any value: see [server.md](server.md).

A file takes the setting of the nearest `package.json` above it, and so do the language server of
VS Code and the Vite plugin. `rook build --markup` and `--no-markup` set it for all files, and so
does `rook({ markup: true })` in Vite. Where it is off, markup, `comp`, `dec` and decorators are
errors that say how to turn them on; `state`, `ref` and the like are keywords only inside a
component anyway. The browser compiler takes it as an option, `compile(source, null,
{ markup: true })`.

Markup in code creates real DOM elements, with no virtual DOM:

```go
const name = "to the home page"
const link = <a href="/" class="nav">Link {name}</a>     // HTMLAnchorElement
```

```js
const link = document.createElement('a')
link.href = '/'
link.className = 'nav'
link.append('Link ', name)
```

- **Syntax as in JSX:** attributes `href="/"`, `href={url}`, `disabled`, `{...attrs}`; children are
  text, `{expression}` and elements; a fragment is `<>...</>`. Attribute names are the HTML ones:
  `class`, `for`.
- **Types:** `<input>` is an `HTMLInputElement`, `<a>` an `HTMLAnchorElement` and so on. Attributes
  that match DOM properties are checked against the property's type. Children are strings, numbers,
  nodes, arrays of them or `?T`; `null` shows nothing.
- **Classes and ARIA:** `class` also takes a list, whose `null`s and empty strings are left out:
  `class={[styles.tab, active ? styles.active : null]}`. A `bool` in an attribute without a
  property, such as `aria-pressed={on}`, is written as `"true"` or `"false"`.
- **SVG:** `<svg>`, the elements inside it and the tags that only SVG has (`<path>`, `<circle>`,
  `<g>`...) are created in the SVG namespace, with `createElementNS`, and their attributes are set
  with `setAttribute`. `<a>`, `<title>` and the other tags HTML has too are SVG only inside `<svg>`;
  the children of `<foreignObject>` are HTML.
- **Creating elements:** an HTML node is created with `document.createElement`. The generated
  code uses assignments for DOM properties and `setAttribute` for other attributes. Initial
  values are evaluated before the node is created.
- **Events:** a function name, `obj.method` or a function literal is the handler. Anything else is
  code that runs on the event, with the variable `event`: `onClick={count++}`,
  `onSubmit={event.preventDefault(); send()}`. So `onClick={save()}` calls `save` on a click.
- **Where markup can start.** `<` at the start of an expression starts markup; after a value it is
  a comparison. The opening tag goes on the same line as `return`.
- **Conditions and loops** are written inside `{...}` as ordinary `if`, `for` and `switch`. The
  elements in their blocks become the content; besides elements, the blocks can hold only nested
  `if` / `for` / `switch` and `const`:

  ```go
  <ul>{for i, product in products {
      if product != null {
          <Product {...product} />
      }
  }}</ul>
  ```

  `with key product.id` after the items finds the blocks of a list again by the key, so a list
  loaded again keeps its blocks.

### Components

A component exists only at compile time: every use of it is replaced by its code.

```go
comp Card(title string, kind string = "info", children Content) {
    return <section class={kind}>
        <h2>{title}</h2>
        {children}
    </section>
}

document.body.append(<Card title="Profile"><p>Text</p></Card>)
```

- **Declaration.** `comp Name(properties) { ...; return <markup> }`, only at the top level of a
  module. The name starts with a capital letter. The body ends with a `return` of markup.
- **An early `return`** returns markup too: `if index > 2 { return <div>end</div> }`. The body runs
  once, when the component is created, so the choice between the `return`s is made once: if what
  the condition reads changes later, the component stays the same. For markup that changes with
  state, use `{if ...}` in the markup.
- **Properties.** These are parameters in Rook syntax, with default values at the end. A property
  of type `?T` or with a default value may be left out. Attributes are checked like the arguments
  of a call: an extra attribute or a missing required property is an error.
- **`children Content`** gets the markup between the tags.
- **Spread** `<Product {...product} />` passes the object's fields named like the properties; other
  fields are ignored, and attributes after the spread override it.
- **Function properties** (`onPress func()`) take code by the same rule as `on*` of elements.
- **Properties are read-only,** except bound ones. To change the parent's state, pass a function
  property, or declare the property with `bind`, `comp Drawer(bind open bool)`: the component
  changes it as its state, and `<Drawer bind:open={menu} />` writes the changes into the parent's
  `menu`. Without `bind:` a bound property is the component's own state, starting from the value
  given.
- **`...attrs`,** the last property, takes the attributes of a use that are not properties;
  `{...attrs}` puts them on one element of the component's markup, created once, and the use is
  checked as if they were written on that element. A class or a style is added to the element's.
- **There is no component in JS:** its code is inlined as a block where it is used, and the values
  of the attributes are computed before that block. The exceptions are recursive and exported
  components and components used as values, see below, and large ones: a component whose copies
  would add more than 100 lines compared to a function and its calls is compiled to a function.
- **Recursive components** (a tree, nested comments) are not inlined but compiled to a function.
  Some use on the cycle must be under a condition (`if`, `for`, a branch of `?:`), or the recursion
  never ends: that is a compile error.
- **Exported components** (`export comp Card`) are imported by name,
  `import { Card } from "./card.rk"`, and used as tags. Their module compiles them to functions,
  `export function $$Card(...)`. The module that uses one calls it, or inlines it by the same
  100-line threshold, with the components of its module that it uses; the names of that module
  come through hidden exports, `export { PREFIX as $$Card$PREFIX }`. A component that assigns a
  variable of its module is always called, since another module can only read it.
- **Components as values.** `content: Intro` is a value of type `comp()`, and
  `comp(title string, kind ?Kind)` lists the properties with their names. A tag takes the
  component from a value: `<section.content />`, or `<Page />` with a variable `Page`. It passes
  the properties in the order of the type, so a component fits a type with the same names in the
  same order; it may have more at the end if they may be left out, and a property with a default
  value fits `?T`. Such a component is a function, `$$Intro`, and the tag calls it. When the value
  depends on state and changes, the component is created again; `ref` and spread are not possible
  on such a tag.

  ```go
  interface Section {
      title string
      content comp()
  }

  const SECTIONS Section[] = [{ title: "Introduction", content: Intro }]

  comp Guide() {
      return <main>{for section in SECTIONS { <section.content /> }}</main>
  }
  ```

**State.** `state` declares a variable that the markup depends on. It is declared like `let`, but
only at the top level of a component's body:

```go
comp Counter(initialValue number) {
    state count = initialValue
    return <button onClick={count++}>Clicked {count} times</button>
}
```

```js
let count = initialValue
const $$button3 = document.createElement('button')
$$button3.addEventListener('click', () => {
  count++
  $$text4.data = count
})
const $$text4 = document.createTextNode(count)
$$button3.append('Clicked ', $$text4, ' times')
```

- **What updates.** The markup that the component creates once: what it returns and the elements
  declared at the top level of its body (`const input = <input />`). Text and attributes that read
  the state are updated in place. Nodes that depend on it (`{items.map(...)}`,
  `{ok ? <b /> : null}`) are created again. A property of a child component that gets the state is
  updated too.
- **What counts as a change:** assignment and `++` of the variable or its fields
  (`user.name = "Ann"`), the mutating methods of arrays (`push`, `splice`, `sort`…) and methods of
  objects, except known reading ones. Changes through variables that point into the state
  (`for todo in todos`, `todos.map(todo => ...)`) are seen too. Changes inside functions the state
  was passed to are not: then the assignment `todos = todos` helps.
- **When.** Changes in event handlers and in the component's functions update the markup right
  away. Changes in the component's body itself, before `return`, update nothing: there is no markup
  yet, and it will be created with the new values. Neither do changes in rendering code: in markup
  expressions and in the functions they call.

Inside a component, `{if ...}`, `{for ...}` and `{switch ...}` that depend on state update too: a
branch is created again only when the choice changes, and the blocks of a list are found by the
array item itself and moved on changes, not created again.

**State of a module.** `state` at the top level of a module is state that its components share:
the components that read it are updated when it changes anywhere in the module, in a function, a
handler or a timer. Other modules import it, `import { items } from "./cart.rk"`, and read it;
changing it there is an error that says to call a function of its module. A component listens while
it is on the page, so its module keeps a set of the updates of the components that read the state,
`$$listeners$items`, and a change runs them.

**Derived values.** `derived double = count * 2` at the top level of a component's body is a value
computed from state and properties. It is read like a constant, and assigning it is an error. When
what it reads changes, it is computed again, before the markup that reads it is updated:

```go
comp Counter(initialValue number) {
    state count = initialValue
    derived double = count * 2
    return <button onClick={count++}>{count} × 2 = {double}</button>
}
```

```js
let count = initialValue
let double = count * 2
// ...creating the nodes...
function $$updateCount2() {
  double = count * 2
  $$text5.data = count
  $$text6.data = double
}
```

- It is one name and one expression, or a block that computes it (below); its type may be
  written: `derived left number = ...`. It is declared only in a component (or a decorator), like
  `state`.
- It is computed again also when the body of the component changes the state before the markup
  exists, so it is right wherever it is read. One that reads no state and no properties that get
  the parent's state is a constant.

**A derived block.** A value that takes several statements to compute is a block after the name,
which ends with a `return` of the value. In JS the block becomes a function, called first and by
the updates of what it reads:

```go
comp Todos() {
    state todos Todo[] = []
    derived summary string {
        const done = todos.filter(todo => todo.done).length
        if done == 0 {
            return "Nothing done"
        }
        return `${done} of ${todos.length} done`
    }
    return <p>{summary}</p>
}
```

```js
const $$computeSummary3 = () => {
  const done = todos.filter((todo) => todo.done).length
  if (done === 0) {
    return 'Nothing done'
  }
  return `${done} of ${todos.length} done`
}
let summary = $$computeSummary3()
// ...creating the nodes...
function $$updateTodos2() {
  summary = $$computeSummary3()
  $$text5.data = summary
}
```

- The block is the body of a function without parameters: `const`, `let`, `if`, `for`, `switch`
  and `return`, but no `state` or other declarations of a component. The type is inferred from the
  `return`s, as for a function without results, or checked against the one written. An object type
  goes in parentheses, as after the parameters of a function: `derived point ({ x, y number }) { ... }`.
- Every way through the block ends with a `return` of one value: otherwise it is an error.
- What it reads is what its code reads, the local functions it calls included. One that reads no
  state runs once, as `(() => { ... })()`.
- It computes and changes nothing: assigning state in it is an error, and it is computed while the
  markup is created and updated, so it calls no updates.
- `public derived` of a decorator may be a block too.

**Effects.** `effect { ... }` at the top level of a component's body runs once the markup is
created, and again after the updates whenever what it reads changes. What it reads is what its code
reads while it runs: not in the functions it creates (`setInterval(() => ...)`) or in its
`defer`, and not the variables it writes. It cleans up with `defer`: the deferred call runs before
the effect runs again, and when `{if}`, `{switch}` or `{for}` removes the component.

```go
comp Todos() {
    state todos string[] = load()
    // Saved again on every change of the list.
    effect {
        localStorage.setItem("todos", JSON.stringify(todos))
    }
    // ...
}
```

- An effect returns nothing. Unlike `mount`, it does not wait for the markup to be in the
  document, and it runs again.
- An effect after an early `return` of the component may not be created, so, like the markup
  there, it does not run again on changes.

**Two-way binding.** `bind:value={name}` on `<input>`, `<textarea>` and `<select>` and
`bind:checked={done}` on `<input>` show the variable's value and write what the user entered into
it. Anything assignable can be bound: a variable or a field. The type is `string`, `number` (only
for `<input type="number">` and `type="range"`) or `bool` for `checked`.
For `<select>`, the binding applies the model value after creating its options and reapplies
it after reactive updates to the options. A missing option leaves the selection empty.

A boolean `disabled` on `<fieldset>` controls the native disabled state of the group.
ARIA attributes such as `aria-disabled` receive string values.

**Mounting.** `mount { ... }` at the top level of a component's body runs once its markup is on
the page. What it defers with `defer`, as an effect does, runs when `{if}`, `{switch}`, `{for}` or
a branch of `?:` in markup removes the markup:

```go
comp Clock() {
    state time = new Date().toLocaleTimeString()
    mount {
        const timer = setInterval(() => {
            time = new Date().toLocaleTimeString()
        }, 1000)
        defer clearInterval(timer)
    }
    return <p>It is {time}</p>
}
```

- **For every instance.** `mount` runs for every created component: twice for a list of two
  `<Fruit />`. To do something once for the whole list, write `mount` in the component that creates
  the list.
- **When.** Only when the markup is in the document. That is checked in a microtask after the
  code that created the component: by then `document.body.append(...)` or an `{if}` branch has
  usually inserted the markup, and the browser has not drawn a frame yet, so `focus()` and measuring
  sizes work. Markup created earlier and inserted later (`const card = <Card />`, then
  `document.body.append(card)` in a timer) mounts when it is inserted: while some markup waits, a
  `MutationObserver` watches the document. If `{if}`, `{switch}` or `{for}` removes the markup
  before that, `mount` does not run.
- **The body of `mount`** is a function that runs later, like an event handler: changes of state in
  it update the markup, and `return` belongs to it, not to the component.
- **Cleaning up is `defer`,** as in an effect, and `mount` returns nothing:
  `mount returns nothing; clean up with defer, e.g. defer clearInterval(timer)`. As everywhere,
  `defer f(x)` takes `x` at the `defer`; `defer { ... }` reads what it uses when it runs, which
  matters for a value that changes later: `defer { editor?.dispose() }`. A `defer` inside an `if`
  cleans up only when it ran.
- **Who runs the cleanup.** `{if}`, `{switch}` and `{for}` blocks know which components were
  created in them, nested blocks included, and run their cleanup when they remove them. Markup that
  the program inserted by itself (`document.body.append`) and removes by itself does not: its
  cleanup does not run.
- `mount` can be written several times; they run in order.
- `mount` is a keyword only at the start of a statement in a component's body: a function named
  `mount` elsewhere is an ordinary function.

```js
const $$cleanups3 = [];
$$mount(() => $$mountNode2, () => {
  const timer = setInterval(() => { ... }, 1000);
  $$cleanups3.push(() => clearInterval(timer));
}, $$cleanups3);
```

**References.** `ref name` at the top level of the body of a component or a decorator names an
element of its markup, which `ref={name}` gives:

```go
comp Search() {
    ref input
    mount {
        input.focus()
    }
    return <form class="search">
        <label for={input.id}>Find</label>
        <input id="query" ref={input} />
    </form>
}
```

```js
const input = document.createElement('input')
input.id = 'query'
$$mount(
  () => $$mountNode2,
  () => {
    input.focus()
  },
)
// ...the markup fills the element in instead of creating it:
$$label3.htmlFor = input.id
```

- **The element exists from the start.** It is created where the ref is declared, with its
  constant attributes: those written as a string or without a value, before any `{...spread}`.
  The markup sets the rest where it is written: values in `{...}`, handlers, `bind:` and children.
  So a ref is never `null`, and markup can refer to an element written further down.
- **The type** is that of the element (`HTMLInputElement`), or the one written:
  `ref input HTMLElement`. A ref cannot be assigned, and it is not state.
- **Once.** A ref is bound to one element, in markup created exactly once: what a `return` gives,
  `const x = <...>` at the top level of the body, the children of components there, and the wrapper
  of a decorator, for the refs of the decorator. Inside `{if}`, `{for}`, `{switch}`, expressions and
  functions a ref is an error. If an early `return` gives other markup, the element stays as it was
  declared, outside the document.
- **A ref to a component,** `<Card ref={card} />`, points to the element at the top of what `Card`
  creates, through the wrappers of its decorators. The ref creates that element, and `Card` fills
  it in: an inlined one directly, a function through `this`, `{ $$root }`. A component with
  several `return`s, one that returns a fragment, or a wrapper that returns some other expression
  cannot be pointed to: the element is not known in advance. A component cannot have a property
  named `ref`.

**Styles.** `style { ... }` at the top level of the body of a component or a decorator is CSS for
its own markup:

```go
comp Badge(color string) {
    style {
        .badge { padding: 2px 8px; background: {color}; }
    }
    return <span class="badge">new</span>
}
```

- **Scope.** The elements of the component's own markup get the class `rook-badge-<hash>`, and so
  does every compound selector, so the rules reach neither the rest of the page nor the markup of
  `children` and other components. `:global(...)` keeps a selector as it is.
- **Values from code.** `{expr}` in the value of a declaration (`name:` followed by a space or a
  value) is a string or a number. The value becomes a CSS variable that the compiler sets on the
  element the component returns, and again when what it reads changes.
- **The CSS** is added to `<head>` once by the code of the module, with `$$style`. A selector that
  matches no element of the markup is a warning, which does not stop compilation.

**CSS modules.** `import styles from "./button.module.css"` reads the file at compile time. Its
classes get names of their own, `button_14zwdg2`, and `styles` is an object of them: its type has a
`string` field for each class, so `styles.buton` is a compile error, and `styles[kind]` with
`kind "primary" | "ghost"` is checked too. Tags, `:root` and `:global(...)` stay global. The
import becomes the object, and the module adds the CSS to the page with `$$style`; the file is
not imported at runtime, so this works with `rook build` and with Vite. A class that the module
never names is a warning, unless it reads `styles` with a key that is not known.

**Web components.** `@html-tag` before `comp` makes a component a custom element as well, so it
works in plain HTML, in other frameworks and from JS. The tag is the component's name in kebab case,
or the one given in the decorator:

```go
@html-tag comp mainPage() { ... }               // <main-page>
@html-tag("app-card") comp Card(title string) { ... }   // <app-card>
```

- **The name** follows the rules of HTML: lowercase letters, digits, `-`, `.` and `_`, starting
  with a letter, with at least one hyphen, and not one of the names HTML reserves (`font-face`...).
  A name that breaks them, or a tag used by two components, is a compile error. Without a name in
  the decorator, the component may start with a lowercase letter: `@html-tag comp mainPage()`.
- **Rendering.** The element creates the component's markup in its shadow root when it is connected
  to the document. When it is disconnected and not inserted back in the same task, the markup is
  removed and what `mount` deferred runs; moving the element keeps its markup and
  state. `children` is a `<slot>`.
- **Properties.** Every property except `children` is a JS property of the element; setting it
  updates the markup. Properties of type `string`, `number` or `bool` (also nullable, literal
  types and their unions) have attributes too: `itemCount` is `item-count`. The attribute is
  converted by the type: a string as it is, a number with `Number()`, a bool is `true` when the
  attribute is there. A removed attribute leaves the default value. Arrays, objects and functions
  are only JS properties.
- **Missing properties.** An element written in HTML has no properties until they are set, so a
  property without a default value gets its zero value (`""`, `0`, `false`, `[]`, `null`). A
  property whose type has no zero value needs a default value or a nullable type. Properties cannot
  have the names of `HTMLElement` properties that the element needs: `id`, `style`, `hidden`,
  `className`, `slot`...
- **In markup of the same module** `<app-card title="Hi" item-count={2} />` sets the properties
  directly, so they are checked like the properties of a component and may be objects or functions.
- **Definition.** `customElements.define` is called at the end of the module, when the names the
  component uses have their values. Properties set on an element before that are kept.

```js
class $$CardElement extends HTMLElement {
  static observedAttributes = ['title']
  connectedCallback() {
    /* $$Card(...) into this.shadowRoot */
  }
  disconnectedCallback() {
    /* the cleanup of mount */
  }
  attributeChangedCallback(name, old, value) {
    /* this.title = value ?? undefined */
  }
  set title(value) {
    /* updates the markup */
  }
}
customElements.define('app-card', $$CardElement)
```

**Decorators.** `dec name(parameters) { ... }` declares logic that is added to the components it
is applied to: state, functions, `mount` and a wrapper around what the component returns. A
decorator is applied with `@name(arguments)`
before `comp`; like a component, it exists only at compile time, and its code is inlined into each
component.

```go
dec counter(start number = 0) {
    public state count = start
    let clicks = 0

    public func add() {
        count++
        clicks++
    }

    mount {
        console.log("counting from", start)
    }
}

@counter(5)
comp Clicker(label string) {
    return <button onClick={@counter.add()}>{label}: {@counter.count}</button>
}
```

- **Parameters** are written as for functions, but may have default values at the end. The
  arguments are positional; without arguments the parentheses can be left out: `@counter`. They
  are evaluated for every instance with the component's properties in scope, so
  `@counter(label.length)` works; when a property changes, the argument is computed again. In the
  decorator its parameters are read-only.
- **The body** may hold `state`, `const`, `let`, `ref`, `style`, functions, `mount` and, at the end, the
  `return` of a wrapper; its refs are bound in the markup of the wrapper. Its own names are used in
  it as usual; the component does not see them unless they are `public`.
- **Public members** are `public state`, `public derived`, `public const` and `public func`;
  there is no `public let`. The component reads state, derived values and constants as
  `@counter.count` (in markup this updates like its own state) and calls functions as
  `@counter.add()`. Outside the decorator its members are read-only: `@counter.count = 0` or
  `@counter.items.push(x)` is an error, changes go through its public functions.
- **The decorator does not see the component**, only its arguments, so it fits any component.
- **The wrapper** `return (content Element) => ...` gets what the component returned, and what it
  returns is what the component gives in the end. It is a function literal with one parameter, whose
  type is written: it limits where the decorator can be applied (`(form HTMLFormElement) => ...`
  only fits components that return a form), and the type of `<Clicker />` is what the outermost
  wrapper returns. The wrapper is called once, when the component is created; to change what is
  shown later, its markup reads the decorator's state, and it updates like the component's own. A
  wrapper returns once, at the end of its body.
- **Dependencies.** A public member read such as `@cart.count` gives the compiler a dependency
  on `@cart`. A decorator can get it from context or from an earlier application on the same
  component. Decorators that depend on each other are an error.
- **Including.** `dec card(title string) includes framed(title), likes { ... }` applies them with
  it, above its own body; their arguments see its parameters. The component reads their public
  members through it, `@card.count`, and `@card` counts as `@likes` applied, for context requirements and for
  detecting repeated application. An exported decorator cannot include others yet. A `public ref` of a decorator is
  read as `@framed.box`: the ref is read-only, its element is not.
- **Several decorators**, `@a @b comp X`: the bodies run from top to bottom, then the body of the
  component; the wrappers apply from the bottom up (the result of the component goes to `b`, the
  result of `b` to `a`); `mount` runs from the inside out (the component, `b`, `a`), the
  cleanup in the reverse order. A decorator applied twice is an error, and `@html-tag` must be the
  first one.
- **The names of the module** that a decorator and its arguments use must not be declared in the
  component: its code runs inside the component.
- `dec` is a keyword only at the start of a declaration at the top level of a module.
- **Modules.** `export dec` exports a decorator; another module imports it by its name,
  `import { counter } from "./counter.rk"`, and applies it as usual. Its code is inlined there,
  and the names of its own module that it uses come through hidden exports:
  `export { log as $$counter$log }` in its module, `import { $$counter$log } from "./counter.js"`
  where it is applied. So an exported decorator cannot assign the variables of its module (other
  modules can only read them), and the decorators it needs are exported too. The components of
  its module that its code uses go with it, like those of an inlined component of another module;
  they cannot use components or decorators that their module imports yet.
- Not yet: renaming a decorator on import, `return` inside the `if` or `for` of a wrapper, and
  combining decorators.

```go
dec notFound() {
    state missing = false

    public func show() {
        missing = true
    }

    return (page Element) => <div class="page">{missing ? <NotFoundPage /> : page}</div>
}
```

In JS the decorator's code goes into the component's block, with its names prefixed. A wrapper is
inlined where the component returns: its markup is created first, in the variable of the
parameter (`$$notFound$page`), then the wrapper's markup around it.

```js
const $$counter$start = 5
let $$counter$count = $$counter$start
let $$counter$clicks = 0
function $$counter$add() {
  $$counter$count++
  $$updateCounter$count2()
  $$counter$clicks++
}
```

### Stores and context

`store Cart() { ... }` in a browser module declares both the type `Cart` and the
factory `Cart()`. The body declares `state`, `derived`, local variables and
functions. `public` exposes readable fields and callable methods. `export store`
exports the type and factory. Each factory call has its own state. Reading its
reactive fields in markup, `derived` or `effect` subscribes the dependent update to
that instance.

A read of `@cartScope.cart` resolves the closest `@cartScope` in the component
creation chain. Read public members as `@cartScope.cart`. The compiler checks known
trees and calls through a component value check their context at runtime.

### Hooks

A component can reuse logic from a module-local
`hook useCounter(initial number) { ... }`. A call takes the form
`const counter = useCounter(initial)` at the top level of a component or another hook.
Each call gets its own local bindings and takes positional arguments.

The declaration ends with a record of members, such as `return { count, doubled, reset }`.
Each field names a local value or a member of a nested hook, and may give it another name,
such as `return { count: inner.value }`. Reads and writes through `counter.count` access the
underlying binding. State can be written and derived values are read-only. Use direct member
access and pass individual members to functions. The compiler inlines the body at the call
site and resolves the member record at compile time. Use distinct names for component bindings
and module names referenced by the hook.

In the browser, arguments follow their reactive sources and each state initializer runs once.
`mount`, `effect` and their `defer` belong to the calling component.

On the server, hooks follow the async body of the calling component. Use `let` and `const`,
`await` for data loading, and `defer` for cleanup at the end of the component. See
[hooks on the server](server.md#hooks-on-the-server).

## 11. Operators: differences from JS

| Rook              | JS          | Note                                                      |
| ----------------- | ----------- | --------------------------------------------------------- |
| `a == b`          | `a === b`   | the language has no loose comparison                      |
| `a != b`          | `a !== b`   |                                                           |
| `x == null`       | `x == null` | stays loose: catches both `null` and `undefined`          |
| `a = b`, `a += b` | the same    | only as a statement: `f(a = 1)`, `a = b = c` are errors   |
| `i++`, `i--`      | the same    | only as a statement: `a = i++` is an error; no `++i`      |
| `&&`, `\|\|`, `!` | the same    | only for `bool`; a default value is written with `??`     |
| `a + b`           | the same    | numbers or strings; `"a" + 1` is an error, use a template |
| `x as T`          | `x`         | the types must be related, see below                      |
| `delete obj.key`  | the same    | only as a statement, see below                            |

The rest is as in JS: arithmetic, comparisons, bitwise operations, `**`, `??`, `?.`, `? :`,
`typeof`, `instanceof`, `new`, spread `...`, indexing `xs[i]`.

The language has no `var`, `function`, `===`, `while`, `do...while`, `for...in`, `with` or comma
operator.

- **`value as Type`** sees a value as another type, as in TypeScript, and leaves nothing in JS. The
  types must be related, one assignable to the other: `element as HTMLInputElement` and
  `JSON.parse(text) as Config` pass, `count as string` is an error. `as` binds like a comparison:
  `a + b as number > c` is `((a + b) as number) > c`. A variable named `as` is still a name.
- **`delete obj.key`** removes a key of a map (`{ [string]: T }`), a field of type `?T`, or a field
  of an `any`; a required field cannot be deleted, and an array needs `splice`. It is a statement,
  also in handlers, and in a component it updates what reads the object. `delete` is a keyword only
  at the start of a statement.

Only a function call or `new` can be a statement on its own: a line `a + b` or
`user.name` by itself is an error. This catches typos and a line break before a binary operator:

```go
const total = price
    + tax              // error: there is already a ; after price, and "+ tax" does nothing
```

## 12. Type checking

The compiler checks types before generating JS; a program with type errors does not compile
(`rook build --no-check` skips the check).

```
hello.rk:4:17: error: cannot use ?User as User: it may be null, check it first
hello.rk:7:13: error: "u" may be null: check it with "if u != null" or use "?."
hello.rk:9:11: error: cannot add string and number: use a template string, e.g. `${a}${b}`
```

### What is checked

- The types of values in declarations, assignments, arguments and `return`; the number of arguments
  and results; `missing return` if a function with a result can reach the end of its body.
- Null safety: using fields and methods of `?T`, passing `?T` where `T` is expected.
- The conditions of `if`/`for`/`?:` and the operands of `&&`, `||`, `!` must be `bool`.
- Operators: `+` for two numbers or two strings, arithmetic only for numbers, `==` only for
  comparable types.
- Names: unknown variables and types, assignment to constants and loop variables, `_` as a value.
- Classes: `private`/`protected` visibility, the constructor's arguments, a `super(...)` call in the
  constructor of a subclass, compatible overridden methods, `implements`, fields without a zero
  value that are not assigned.
- Object literals: missing fields, extra fields (a likely typo), the types of fields.

### Narrowing

The type of a local variable or a parameter narrows from `?T` to `T`, and so does the type of a
path of fields from one, `order.delivery` (see below):

- inside `if x != null { ... }` and in the branches of `?:`;
- after `if x == null { return }` (and `throw`, `break`, `continue`, or a call of a function whose
  result is `never`, as `process.exit(1)`);
- on the right side of `x != null && x.ok` and `x == null || x.ok`;
- in the body of the loop `for x != null { ... }`;
- after an assignment of a value that cannot be `null`.

Unions narrow the same way:

- `typeof x == "string"` keeps the members for which `typeof` gives `"string"`, and `!=` the rest;
  for `any` it narrows to `string`, `number` or `bool`;
- `x instanceof Point` keeps the instances of `Point` and removes them in the false branch;
- `Array.isArray(x)` narrows an `unknown` value to `unknown[]` in the true branch. For a union
  of an array and a primitive type, the array stays in the true branch and the primitive stays
  in the false branch;
- `filter == "all"` narrows a union of literals to `"all"`, and `!=` removes `"all"`;
- in `switch filter { case "active": ... }`, in each branch `filter` is the literals of its `case`,
  and in `default` those that matched no `case`;
- comparing a tag, `d.kind == "courier"` or `switch d.kind`, keeps the members of a union with this
  tag (section 3, Tagged unions).

An assignment to a variable ends its narrowing. In a loop, variables that change in it are not
narrowed. In a closure, narrowing is kept only for constants and variables that are never
reassigned.

**Paths.** A path is a chain of `.field` from a local variable, a parameter, `state`, `derived`
or a `const` of the module: `order.delivery`, `response.data.user`. It narrows the same ways as a
variable, without an intermediate `const`:

- an index `a[i]`, a call and `?.` end a path: `users[0].boss` is not narrowed;
- only data fields narrow, not getters and methods: a getter may give another value each time;
- an assignment to the path or to its start ends its narrowing, and so does one to its tag, which
  may make it another member of the union: `order = ...`, `order.delivery = ...` and
  `order.delivery.kind = ...` end that of `order.delivery`, but `order.delivery.floor = 2` does
  not. A tag of a variable is the same: `d.kind = ...` ends the narrowing of `d`;
- in a loop, paths that it assigns are not narrowed; in a closure, the narrowing of a path is kept
  when its variable is a constant or is never reassigned.

A call of a function that changes the object does not end the narrowing of its paths, as in
TypeScript: after `if order.delivery.kind == "courier" { reset(order) }` the compiler still
considers `order.delivery` a `Courier`. This is a deliberate trade-off for convenience: a function
that replaces a field of an object it is given is rare, and checking every call would undo the
narrowing almost everywhere.

### Type inference

- `let x = value` gets the type of the value; `null` and `[]` without a declared type are errors.
- The parameters of an arrow function take their types from the context: `xs.map(x => x * 2)`,
  `apply(n => n > 0)`. The result of an arrow function is inferred from its body.
- A generic constructor can infer a type from method calls on a callback parameter. For a
  `new ReadableStream(...)` call, the declaration supplies the controller type. If the `start`
  callback calls `controller.enqueue('hello')`, Rook infers `ReadableStream<string>`.
- The type of array items is the common type of all of them: `[1, null]` is `(?number)[]`.

### Built-in JS types

By default, the compiler uses TypeScript's lib files (ES2025 and DOM) and the global `@types`
packages available to the project. For example, `@types/node` provides `process` and `Buffer`:

- `document`, `window`, `fetch`, `Promise`, `Map`, `Set`, `Date`, `URL`, `Object`… are typed:
  `document.getElementById("app")` is a `?HTMLElement`, `new Map()` with
  `let m Map<string, number>` is a `Map<string, number>`, and `m.get(k)` is a `?number`;
- `<input>` creates an `HTMLInputElement` with all the members from `HTMLElementTagNameMap`;
- `event` in `onClick` is a `PointerEvent`, in `onKeyDown` a `KeyboardEvent` (from
  `HTMLElementEventMap`), and `event.currentTarget` is the element itself. `event.target` is a
  `?EventTarget`, as in TypeScript;
- `window.addEventListener("keydown", event => ...)` and the corresponding
  `removeEventListener` infer `KeyboardEvent` from `WindowEventMap`. Custom event names use
  the overload for arbitrary strings;
- `x instanceof HTMLInputElement` narrows the type, although in lib.dom it is a constructor, not a
  class;
- strings, numbers and arrays have all the methods of `String`, `Number` and `Array<T>`.

TypeScript supplies the signatures and overloads for `console`, `Math`, `JSON`, timers and
the methods of strings, numbers and arrays. Results that can be `undefined` in TypeScript, such as
`find`, `pop` and `at`, are nullable in Rook. Rook provides its own declarations for the
predeclared functions and the `Error` class of its `error` type.

The playground uses standard-library and DOM types generated from TypeScript declarations by
`npm run browser:types`. The browser loads a compact data set that includes `document`, `fetch`,
`Map`, `Promise`, timers and streams. Large interfaces retain a selected set of members. Results
whose shape is unknown, such as `Response.json()`, have type `unknown` and can be checked with
`decode<T>`.

The types from imported `.rk` modules are checked: the compiler reads those modules itself. The
types of other imports come from TypeScript declarations (section 10).

## 13. Example program

This Rook program demonstrates classes, multiple return values, error handling, nullable results,
and `defer`. Read the complete source in [examples/hello.rk](../examples/hello.rk).

## 14. After 1.0

- **A WASM backend** for a subset of the language (numbers, arrays, classes).

Planned next, around goroutines and what the browser has:

- **State that survives a reload.**
