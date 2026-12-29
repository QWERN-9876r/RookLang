import { resolve } from 'node:path'
import type { CoreCompileOptions, Markup } from '../../compiler/compile.ts'
import { filesOf } from '../../project/compile.ts'
import { markupFor } from '../../project/config.ts'
import { editorModuleLoader, type ModuleLoader } from '../../project/modules.ts'
import { completeModule, type CompletionList } from '../completion.ts'
import { moduleCompletion } from './module-completion.ts'
import { importCompletions } from './auto-import.ts'
import { navigateModule, type EditorLocation, type NavigationResult } from './navigation.ts'
import { referenceSearch, type ReferenceLocation, type ReferenceOptions } from './references.ts'
import { signatureHelpModule, type SignatureHelp } from './signature-help.ts'

/**
 * What can be written at `offset` in a module, for editors: names, members, types, tags and
 * attributes, and after them the names that other modules of the package export, with the imports
 * they need. The imports are read from disk, like those of `compile`.
 */
export function complete(
  source: string,
  offset: number,
  options: { filename?: string; markup?: Markup } = {},
): CompletionList {
  const { filename } = options
  const module = filename && moduleCompletion(source, offset, filename)

  if (module) return module

  const list = completeModule(source, offset, {
    ...filesOf(filename, true, options.markup),
    markup: options.markup ?? markupFor(filename),
  })

  if (filename === undefined) return list

  return { ...list, items: [...list.items, ...importCompletions(source, filename, list)] }
}

/** The type and definition of the symbol at an editor offset. */
export function navigate(
  source: string,
  offset: number,
  options: { filename?: string; markup?: Markup } = {},
): NavigationResult | null {
  return navigateModule(
    source,
    offset,
    {
      ...filesOf(options.filename, true, options.markup),
      markup: options.markup ?? markupFor(options.filename),
    },
    options.filename,
    options.markup,
  )
}

export function references(
  source: string,
  offset: number,
  options: ReferenceOptions = {},
): ReferenceLocation[] {
  return referenceSearch(source, offset, options, referenceOptions(source, options))
}

export function rename(
  source: string,
  offset: number,
  newName: string,
  options: ReferenceOptions = {},
): (EditorLocation & { newText: string })[] {
  return referenceSearch(source, offset, options, referenceOptions(source, options), newName).map(
    ({ filename, start, end, replacement }) => ({
      filename,
      start,
      end,
      newText: replacement ?? newName,
    }),
  )
}

function referenceOptions(source: string, options: ReferenceOptions) {
  const documents = new Map(options.documents)

  if (options.filename) documents.set(resolve(options.filename), source)

  const load = editorModuleLoader(documents)

  return (file: string | undefined) => editorOptions(file, options.markup, load)
}

export function signatureHelp(
  source: string,
  offset: number,
  options: { filename?: string; markup?: Markup } = {},
): SignatureHelp | null {
  return signatureHelpModule(
    source,
    offset,
    editorOptions(options.filename, options.markup),
    options.filename,
  )
}

function editorOptions(
  filename: string | undefined,
  markup: Markup | undefined,
  loadModule?: ModuleLoader,
): CoreCompileOptions {
  return { ...filesOf(filename, true, markup, loadModule), markup: markup ?? markupFor(filename) }
}
