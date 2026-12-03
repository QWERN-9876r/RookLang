import type * as ast from '../ast.ts'
import { func, method, property } from './types/constructors.ts'
import type { ObjectType, Type } from './types/model.ts'

function mutex(name: string, ...methods: string[]): ObjectType {
  return {
    kind: 'object',
    name,
    call: null,
    members: new Map(methods.map((name) => [name, method(func([], []))])),
  }
}

const R_MUTEX = mutex('rMutex', 'mute', 'unmute')
const W_MUTEX = mutex('wMutex', 'mute', 'unmute')
const RW_MUTEX = mutex('rwMutex', 'mute', 'unmute', 'readMute', 'readUnmute')

RW_MUTEX.members.set('read', { ...property(R_MUTEX), readonly: true })
RW_MUTEX.members.set('write', { ...property(W_MUTEX), readonly: true })

export const MUTEX_TYPES = new Map([
  ['rwMutex', RW_MUTEX],
  ['rMutex', R_MUTEX],
  ['wMutex', W_MUTEX],
])

export type MutexShape = 'mutex' | 'readMutex' | 'writeMutex'

export function isMutexShape(shape: unknown): shape is MutexShape {
  return shape === 'mutex' || shape === 'readMutex' || shape === 'writeMutex'
}

export function mutexShape(type: Type | undefined): MutexShape | undefined {
  if (type === R_MUTEX) return 'readMutex'
  if (type === W_MUTEX) return 'writeMutex'
  if (type === RW_MUTEX) return 'mutex'

  return undefined
}

export function mutexInitializer(type: string | Type | undefined): string | undefined {
  switch (mutexShape(typeof type === 'string' ? MUTEX_TYPES.get(type) : type)) {
    case 'mutex':
      return 'new $$rwMutex()'

    case 'readMutex':
      return 'new $$rwMutex().read'

    case 'writeMutex':
      return 'new $$rwMutex().write'

    default:
      return undefined
  }
}

/** Fields whose resolved type supplies a fresh mutex as their initializer. */
export const mutexDefaults = new WeakMap<ast.FieldDeclaration, string>()

export function mutexAcquisition(
  node: ast.Expression,
  types: WeakMap<ast.Expression, Type> | undefined,
): ast.MemberExpression | null {
  if (node.kind !== 'CallExpression' || node.callee.kind !== 'MemberExpression') return null

  const member = node.callee

  const shape = mutexShape(types?.get(member.object))

  return shape &&
    (member.property.name === 'mute' || (shape === 'mutex' && member.property.name === 'readMute'))
    ? member
    : null
}
