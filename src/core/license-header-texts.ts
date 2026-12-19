import type { LicenseEntry } from '../data/types'

export function orLaterHeaderTexts(text: string): string[] {
  if (!/\bor later\b/i.test(text)) return [text]
  return [
    text,
    ...['or any later version', 'or at your option any later version'].map(
      (phrase) => text.replace(/\bor later\b/gi, phrase),
    ),
  ]
}

export function canonicalLicenseHeaderTexts(
  entry: Pick<LicenseEntry, 'licenseId' | 'name'>,
): string[] {
  const texts = [entry.licenseId, entry.name]
  if (entry.licenseId === 'BlueOak-1.0.0') texts.push('Blue Oak Model License')
  const idVersion = /^([A-Za-z]+)-(\d+(?:\.\d+)+)$/.exec(entry.licenseId)
  if (idVersion) {
    const [, prefix, version] = idVersion
    texts.push(prefix + ' v' + version, prefix + ' v ' + version)
    const majorVersion = /^(\d+)\.0$/.exec(version)?.[1]
    if (majorVersion)
      texts.push(prefix + ' v' + majorVersion, prefix + ' v ' + majorVersion)
  }
  for (const match of entry.name.matchAll(/\bv?(\d+(?:\.\d+)+)\b/g)) {
    const matchedVersion = match[0]
    const version = match[1]
    texts.push(
      entry.name.replace(matchedVersion, version),
      entry.name.replace(matchedVersion, 'version ' + version),
      entry.name.replace(matchedVersion, 'v ' + version),
      entry.name.replace(matchedVersion, 'v' + version),
    )
    const majorVersion = /^(\d+)\.0$/.exec(version)?.[1]
    if (majorVersion) {
      texts.push(
        entry.name.replace(matchedVersion, majorVersion),
        entry.name.replace(matchedVersion, 'version ' + majorVersion),
        entry.name.replace(matchedVersion, 'v ' + majorVersion),
        entry.name.replace(matchedVersion, 'v' + majorVersion),
      )
    }
  }
  return texts
}
