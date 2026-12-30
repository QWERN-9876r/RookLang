const loadingDotsImport =
  /^import[ \t]+\{\s*LoadingDots\s*\}[ \t]+from[ \t]+(['"])#rook-ui\/loading-dots\.rk\1[ \t]*$/m

// Only the prebuilt catalog modules can supply Three.js. The compiler-only path
// for edited playground programs has no module loader.
export function canRunExample(source: string, prebuilt = false): boolean {
  if (prebuilt) {
    source = source.replaceAll(/^import \{[^}]+\} from (['"])(?:three|rooklang\/compiler)\1$/gm, '')
  }

  return !source.replace(loadingDotsImport, '').includes('import ')
}

/** The playground can run the self-contained Rook UI component with the example as one module. */
export function inlineExampleUi(source: string, loadingDots: string): string {
  if (!loadingDotsImport.test(source)) return source

  const program = source.replace(loadingDotsImport, (line) => line.replace(/[^\n]/g, ' '))
  const component = loadingDots.replace(/^export (?=comp LoadingDots\()/m, '')

  return `${program}\n\n${component}`
}
