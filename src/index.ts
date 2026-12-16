export { format } from './language-service/format.ts'
export { importFixes, type ImportFix } from './language-service/node/auto-import.ts'
export type { CompileResult } from './compiler/compile.ts'
export type { Completion, CompletionList, TextEdit } from './language-service/completion.ts'
export type { Diagnostic } from './compiler/diagnostics.ts'
export type { ReferenceOptions, ReferenceLocation } from './language-service/node/references.ts'
export type { SignatureHelp } from './language-service/node/signature-help.ts'
export type { EditorLocation, NavigationResult } from './language-service/node/navigation.ts'
export { formatDiagnostic } from './compiler/diagnostics.ts'
export { SourceFile } from './compiler/source.ts'

export { compile, compileForBrowserDevelopment, type CompileOptions } from './project/compile.ts'
export {
  complete,
  navigate,
  references,
  rename,
  signatureHelp,
} from './language-service/node/service.ts'
