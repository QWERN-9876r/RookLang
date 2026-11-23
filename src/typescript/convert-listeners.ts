import type * as TS from 'typescript';
import { LazyMap, type Type } from '../checker/types.ts';
import { ConverterBase } from './convert-base.ts';

/** Event listener overloads in lib.dom, whose callback argument is an indexed access. */
export abstract class ListenerConverter extends ConverterBase {
  protected eventTypes(signature: TS.Signature): ReadonlyMap<string, Type> | undefined {
    const params = signature.getTypeParameters();
    const [name, listener] = signature.getParameters();

    if (params?.length !== 1 || !name || !listener) return undefined;

    const declaration = signature.getDeclaration();

    if (!declaration || !this.program.isSourceFileDefaultLibrary(declaration.getSourceFile()))
      return undefined;

    const [key] = params;

    if (this.checker.getTypeOfSymbol(name) !== key) return undefined;

    const callback = this.checker.getTypeOfSymbol(listener).getCallSignatures()[0];
    const parameter = callback?.getParameters()[0];
    const type = parameter && this.checker.getTypeOfSymbol(parameter);

    if (!type || !(type.flags & this.ts.TypeFlags.IndexedAccess)) return undefined;
    if (!(signature.getReturnType().flags & this.ts.TypeFlags.Void)) return undefined;

    const { objectType, indexType } = type as TS.IndexedAccessType;
    const constraint = this.checker.getBaseConstraintOfType(key);

    if (indexType !== key || !constraint) return undefined;

    const keys = constraint.isUnion() ? constraint.types : [constraint];

    if (!keys.every((each) => each.isStringLiteral())) return undefined;

    const names = new Set(keys.map((each) => each.value));

    return new LazyMap(
      () => names,
      (event) => {
        if (!names.has(event)) return undefined;

        const property = this.checker.getPropertyOfType(objectType, event);

        return property && this.convert(this.checker.getTypeOfSymbol(property));
      },
    );
  }
}
