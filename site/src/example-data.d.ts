declare module 'virtual:examples-handwritten/en' {
  export const GENERATED: Record<string, string>
  export const HANDWRITTEN: Record<string, { name: string; code: string }[]>
}

declare module 'virtual:examples-handwritten/ru' {
  export const GENERATED: Record<string, string>
  export const HANDWRITTEN: Record<string, { name: string; code: string }[]>
}

declare module 'virtual:program/*' {
  export const program: { code: string; worker: string; executable: string; runtime: object }
  export const loadTrace: () => Promise<{ program: typeof program }>
}
