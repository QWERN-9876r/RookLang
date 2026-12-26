export type ExampleHandwritten = { name: string; code: string }[]

export async function loadHandwrittenExamples(
  language: string,
): Promise<Record<string, ExampleHandwritten>> {
  if (language === 'en') {
    const module = await import('virtual:examples-handwritten/en')

    return module.HANDWRITTEN
  }

  const module = await import('virtual:examples-handwritten/ru')

  return module.HANDWRITTEN
}

export function loadProgress(language: string) {
  return language === 'en'
    ? import('virtual:program/en/shared-progress')
    : import('virtual:program/ru/shared-progress')
}
