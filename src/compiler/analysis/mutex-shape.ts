export type MutexShape = 'mutex' | 'readMutex' | 'writeMutex'

export function isMutexShape(shape: unknown): shape is MutexShape {
  return shape === 'mutex' || shape === 'readMutex' || shape === 'writeMutex'
}
