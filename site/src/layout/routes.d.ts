declare module 'virtual:page-heads' {
  const heads: Record<string, { head: string; intro?: string }>

  export default heads
}

declare module 'rooklang/runtime' {
  export function $$owned(create: () => void): [void, () => void]
}
