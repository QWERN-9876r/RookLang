const PAGE_NAMES: Record<string, Record<string, string>> = {
  en: { docs: 'Documentation', examples: 'Examples', reference: 'Reference' },
  ru: { docs: 'Документация', examples: 'Примеры', reference: 'Справочник' },
}

/** Search the same prose in prerendered chapters and in the development server. */
export function guideText(root: {
  querySelectorAll(selector: string): ArrayLike<{ textContent: string | null }>
}) {
  return Array.from(root.querySelectorAll('p, li, td, h2, h3'), (el) => el.textContent ?? '')
    .join(' ')
    .replaceAll('\n', ' ')
}

export function sectionDescription(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim()

  if (text.length <= 160) return text

  const wordEnd = text.lastIndexOf(' ', 157)

  return text.slice(0, wordEnd > 0 ? wordEnd : 157) + '…'
}

/** JSON-LD shared by the initial response and the guide's client-side section navigation. */
export function sectionSearchData(
  language: string,
  parent: string,
  home: string,
  url: string,
  title: string,
  description: string,
) {
  const end = title.lastIndexOf(' — ')
  const headline = end === -1 ? title : title.slice(0, end)
  const crumbs = [
    { name: 'Rook', item: home },
    { name: PAGE_NAMES[language]?.[parent] ?? parent, item: `${home}${parent}/` },
    { name: headline, item: url },
  ]
  const about = {
    headline,
    name: headline,
    description,
    url,
    inLanguage: language,
    isPartOf: { '@type': 'WebSite', name: 'Rook', url: home },
  }
  const main =
    parent === 'examples'
      ? {
          '@type': 'SoftwareSourceCode',
          ...about,
          programmingLanguage: 'Rook',
          runtimePlatform: 'Browser',
        }
      : { '@type': 'TechArticle', ...about }

  return {
    '@context': 'https://schema.org',
    '@graph': [
      main,
      {
        '@type': 'BreadcrumbList',
        itemListElement: crumbs.map((crumb, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          ...crumb,
        })),
      },
    ],
  }
}
