import type * as ast from '../ast.ts'
import { StoreChecker } from './stores.ts'

export abstract class ComptimeChecker extends StoreChecker {
  protected withComptime<T>(node: ast.FuncDeclaration, check: () => T): T {
    const saved = this.compiling

    this.compiling = node.comptime === true
    try {
      return check()
    } finally {
      this.compiling = saved
    }
  }
}
