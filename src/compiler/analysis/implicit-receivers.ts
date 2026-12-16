import type { Identifier } from '../ast.ts'

/** Unqualified names that the checker resolved to a member of the current receiver. */
export const implicitReceivers = new WeakSet<Identifier>()
