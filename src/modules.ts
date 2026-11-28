import { readFileSync, statSync } from 'node:fs';
import { resolveRookModule } from './aliases.ts';
import { check, type ImportResult, type ModuleExports } from './checker/checker.ts';
import type { Markup } from './compile.ts';
import { markupFor } from './config.ts';
import { parse } from './parser/parser.ts';
import { importDeclarations, libraryFor } from './typescript/importer.ts';

/** Exports of checked modules, by path; reused while the file does not change. */
const cache = new Map<string, { version: string; exports: ModuleExports }>();
const loading = new Set<string>();

/** Finds the types exported by a `.rk` module imported from the file `fromFile`. */
export function loadModuleExports(
  fromFile: string,
  specifier: string,
  markup?: Markup,
): ImportResult {
  // A relative path, or an alias of package.json or tsconfig.json (aliases.ts).
  const path = specifier.endsWith('.rk') ? resolveRookModule(fromFile, specifier) : null;

  if (path === null) return undefined;

  // An explicit CLI or Vite setting applies to dependencies; otherwise each uses its package.
  const mode = markup ?? markupFor(path);
  let version: string;

  try {
    const stats = statSync(path);

    version = `${stats.mtimeMs}:${stats.size}:${mode}`;
  } catch {
    return { error: `cannot find module "${specifier}"` };
  }

  const cached = cache.get(path);

  if (cached?.version === version) return { exports: cached.exports };

  // An import cycle: the module is being checked further up the chain, so it is untyped here.
  if (loading.has(path)) return undefined;
  loading.add(path);
  try {
    const { program, diagnostics } = parse(readFileSync(path, 'utf8'), {
      markup: mode,
    });

    // Syntax errors in the imported module are reported when that module itself is compiled.
    if (diagnostics.length > 0) return undefined;

    const { exports } = check(program, {
      importModule: (next) => loadModuleExports(path, next, markup),
      importDeclarations: (next) => importDeclarations(path, next),
      library: libraryFor(path),
      server: mode === 'html',
    });

    cache.set(path, { version, exports });

    return { exports };
  } finally {
    loading.delete(path);
  }
}
