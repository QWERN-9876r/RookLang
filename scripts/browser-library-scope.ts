import { DOM_TYPES } from '../src/compiler/checker/dom.ts'
import { SVG_TYPES } from '../src/compiler/checker/dom-svg.ts'
import { GLOBAL_VALUES } from '../src/compiler/checker/builtins.ts'
import { BUFFERS } from '../src/compiler/checker/transfer.ts'
import {
  arrayOf,
  func,
  instantiate,
  literal,
  memberNames,
  OPAQUE,
  type FunctionType,
  type Member,
  type TypeParam,
} from '../src/compiler/checker/types.ts'
import type { LibraryTypes } from '../src/project/typescript/library.ts'

// Roots of the browser library. Node globals and third-party declarations stay in the Node compiler.
export const WEB_VALUES = [
  ...GLOBAL_VALUES.keys(),
  'self',
  'URL',
  'URLSearchParams',
  'Error',
  'TypeError',
  'Uint8ClampedArray',
  'SharedArrayBuffer',
  'clearInterval',
  'clearTimeout',
  'addEventListener',
  'removeEventListener',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'queueMicrotask',
  'Worker',
  'MessageChannel',
  'BroadcastChannel',
  'setTimeout',
  'setInterval',
]

export const WEB_TYPES = [
  ...DOM_TYPES.keys(),
  ...SVG_TYPES.keys(),
  ...BUFFERS,
  'String',
  'Number',
  'Boolean',
  'BigInt',
  'Date',
  'RegExp',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'Promise',
  'PromiseLike',
  'Iterator',
  'Generator',
  'AsyncGenerator',
  'URL',
  'URLSearchParams',
  'Request',
  'Response',
  'Headers',
  'AbortController',
  'AbortSignal',
  'ImageData',
  'ReadableStream',
  'WritableStream',
  'TransformStream',
  'TextEncoder',
  'TextDecoder',
  'TextEncoderStream',
  'TextDecoderStream',
  'Blob',
  'ArrayBuffer',
  'ArrayBufferLike',
  'ArrayBufferView',
  'BufferSource',
  'AllowSharedBufferSource',
  'SharedArrayBuffer',
  'WebGLRenderingContext',
  'Worker',
  'MessageChannel',
  'MessagePort',
  'BroadcastChannel',
  'Storage',
]

// Small interfaces keep all their members. Large interfaces retain the portable surface
// supported by Rook's DOM model plus the browser APIs exercised by the playground.
const members = new Set([
  ...[...DOM_TYPES.values(), ...SVG_TYPES.values()].flatMap((type) =>
    type.kind === 'object' ? [...memberNames(type.members)] : [],
  ),
  ...`location document window navigator performance localStorage sessionStorage history crypto
    getElementById getElementsByTagName createElement createElementNS createTextNode
    createDocumentFragment documentElement head body activeElement readyState defaultView
    getContext width height getImageData putImageData drawImage fillRect clearRect fillStyle
    createLinearGradient createRadialGradient createPattern addColorStop beginPath arc fill
    stroke moveTo lineTo fillText font textAlign textBaseline strokeStyle lineWidth
    canvas data buffer length size text html json status ok headers url method body
    ARRAY_BUFFER ELEMENT_ARRAY_BUFFER STATIC_DRAW DYNAMIC_DRAW STREAM_DRAW
    bindBuffer bufferData bufferSubData createBuffer deleteBuffer
    requestAnimationFrame cancelAnimationFrame requestIdleCallback fetch queueMicrotask
    pathname search searchParams hash origin href protocol hostname host port
    addEventListener removeEventListener dispatchEvent getBoundingClientRect
    x y top right bottom left width height setProperty removeProperty getPropertyValue
    classList add remove toggle contains replace style dataset click focus scrollIntoView matches
    value checked title hidden className id name innerHTML outerHTML textContent
    now hardwareConcurrency querySelector querySelectorAll append appendChild removeChild
    getItem setItem removeItem clear key preventDefault stopPropagation keyCode target
    responseType result error stack cause button buttons detail currentTarget relatedTarget
    postMessage onmessage terminate start close`
    .split(/\s+/)
    .filter(Boolean),
])

const standard =
  /^(?:Array|ReadonlyArray|.*Array|String|Number|Boolean|BigInt|Math|CSSStyleDeclaration|ObjectConstructor|ArrayConstructor|Date|RegExp|Promise|Map|Set|WeakMap|WeakSet|Iterator|Generator|AsyncGenerator)/

export function selectedMembers(name: string, keys: string[]): string[] {
  return keys.length <= 30 || standard.test(name) ? keys : keys.filter((key) => members.has(key))
}

export function projectMember(
  library: LibraryTypes,
  owner: string,
  name: string,
  member: Member,
): Member {
  if (owner === 'Document' && name === 'createElement')
    return documentCreateElement(library, member)
  if (owner === 'PromiseConstructor' && (name === 'all' || name === 'resolve')) {
    return promiseResult(library, member, name === 'all')
  }

  return member
}

function documentCreateElement(library: LibraryTypes, member: Member): Member {
  if (member.type.kind !== 'function') return member

  // Rook does not represent keyof-indexed return types. Materialize the HTML tag
  // overloads from the declaration map and keep lib.dom's general string overload.
  const signature = member.type
  const all = [signature, ...(signature.overloads ?? [])]
  const fallback = all.find((each) => each.params[0]?.kind === 'string')

  if (!fallback) return member

  const overloads = [...library.names('tag')].flatMap((tag) => {
    const element = library.element(tag)

    return element
      ? [{ ...fallback, params: [literal(tag), ...fallback.params.slice(1)], results: [element] }]
      : []
  })
  const first = overloads.shift()

  return first ? { ...member, type: { ...first, overloads: [...overloads, fallback] } } : member
}

function promiseResult(library: LibraryTypes, member: Member, all: boolean): Member {
  const promise = library.type('Promise')

  if (member.type.kind !== 'function' || promise?.kind !== 'object') return member

  // The converter cannot lower TypeScript's conditional Awaited<T> or its mapped tuple.
  // Keep the original overloads for other inputs and model the result of JS arrays here.
  const item: TypeParam = { kind: 'param', name: 'T', default: OPAQUE }
  const result = all ? arrayOf(item) : item
  const typed = func([result], [instantiate(promise, [result])], { typeParams: [item] })

  return {
    ...member,
    type: {
      ...typed,
      awaitedParams: [item],
      overloads: [member.type, ...(member.type.overloads ?? [])],
    },
  }
}

/** Try the library's generic overload before its untyped zero-argument fallback. */
export function preferInferredMap(signature: FunctionType): FunctionType {
  const overloads = [signature, ...(signature.overloads ?? [])]
  const inferred = overloads.filter((item) => item.typeParams.length > 0)
  const first = inferred.shift()

  if (!first) return signature

  return {
    ...first,
    overloads: [...inferred, ...overloads.filter((item) => item.typeParams.length === 0)],
  }
}
