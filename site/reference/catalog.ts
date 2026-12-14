/** Stable URLs shared by both translations. Each listed heading is a top-level Markdown section. */
export const DOCUMENTS = [
  { file: 'style-guide', id: 'style-guide', chapters: [] },
  { file: 'best-practices', id: 'best-practices', chapters: [] },
  {
    file: 'spec',
    id: 'language',
    chapters: [
      'compatibility',
      'principles',
      'lexical-structure',
      'variables',
      'types',
      'functions',
      'concurrency',
      'control-flow',
      'errors',
      'classes',
      'interfaces',
      'modules',
      'operators',
      'type-checking',
      'hello-world',
      'future',
    ],
  },
  {
    file: 'server',
    id: 'server',
    chapters: [
      'server-goals',
      'server-config',
      'html-markup',
      'server-components',
      'server-children',
      'server-component-values',
      'server-hooks',
      'server-decorators',
      'request-context',
      'server-entry-point',
      'routes',
      'server-framework',
      'server-codegen',
      'server-compiler',
      'server-stages',
      'server-decisions',
      'server-open-questions',
    ],
  },
] as const

export const REFERENCE_PAGES = [
  'reference',
  ...DOCUMENTS.flatMap(({ id, chapters }) => [
    `reference/${id}`,
    ...chapters.map((chapter) => `reference/${id}/${chapter}`),
  ]),
]
