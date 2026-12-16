import type { FunctionType } from '../../compiler/checker/types.ts'

// Editor metadata stays out of the serialized browser library and type comparisons.
export const signatureParameters = new WeakMap<FunctionType, readonly string[]>()
