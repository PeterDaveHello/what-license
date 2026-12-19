import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { Plugin } from 'vite'

const require = createRequire(import.meta.url)

function packageRoot(id: string): string | undefined {
  // These virtual modules contain runtime code shipped to the browser.
  if (id.startsWith('\0vite/'))
    return dirname(require.resolve('vite/package.json'))
  if (id === '\0rolldown/runtime.js')
    return dirname(require.resolve('rolldown/package.json'))

  return id.match(/^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1]
}

function packageNotice(root: string, files: Set<string>): string {
  const read = (name: string) => readFileSync(join(root, name), 'utf8').trim()
  const { name, version } = JSON.parse(read('package.json'))
  const documents = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort()
  const licenses = documents.filter((file) =>
    /^(?:licen[cs]e|copying)(?:$|[.-])/i.test(file),
  )
  if (!licenses.length) throw new Error('Missing license file for ' + name)
  const texts = [
    ...licenses,
    ...documents.filter((file) =>
      /^(?:notice|copyright)(?:$|[.-])/i.test(file),
    ),
  ].map((file) => {
    const text = read(file)
    if (!text) throw new Error('Empty ' + name + '/' + file)
    // Only Vite's runtime helpers ship, not the tooling listed after its core license.
    return name === 'vite' && file === 'LICENSE.md'
      ? text.split('\n# Licenses of bundled dependencies')[0].trimEnd()
      : text
  })
  // The Apache license appendix is a template, not this package's attribution.
  if (name === 'diff-match-patch') {
    const header = read('index.js').match(/^\/\*\*[\s\S]*?\*\//)?.[0]
    if (!header?.includes('Copyright'))
      throw new Error('Missing diff-match-patch copyright header')
    texts.unshift(header)
  }
  return [
    '===== ' + name + '@' + version + ' =====',
    'Bundled in: ' + [...files].sort().join(', '),
    '',
    texts.join('\n\n'),
  ].join('\n')
}

export function bundledNotices() {
  // Vite passes worker chunks to the client build as opaque assets. Keep the
  // ownership of each worker filename until the final Pages bundle is known.
  const workerRoots = new Map<string, Set<string>>()

  function plugin(worker: boolean): Plugin {
    return {
      name: 'what-license-bundled-notices',
      apply: 'build',
      generateBundle: {
        order: 'post',
        handler(_, bundle) {
          const packages = new Map<string, Set<string>>()
          for (const output of Object.values(bundle)) {
            const roots = new Set<string>()
            if (output.type === 'chunk') {
              for (const [id, module] of Object.entries(output.modules)) {
                if (!module.renderedLength) continue
                const root = packageRoot(id)
                if (root) roots.add(root)
              }
            } else if (output.fileName.endsWith('.css')) {
              // Tailwind embeds its stylesheet before JS module accounting.
              if (Buffer.from(output.source).includes('/*! tailwindcss v'))
                roots.add(dirname(require.resolve('tailwindcss/package.json')))
            } else {
              for (const root of workerRoots.get(output.fileName) ?? [])
                roots.add(root)
            }
            if (worker) {
              workerRoots.set(output.fileName, roots)
            } else {
              for (const root of roots) {
                const files = packages.get(root) ?? new Set<string>()
                files.add(output.fileName)
                packages.set(root, files)
              }
            }
          }
          if (!worker) {
            this.emitFile({
              type: 'asset',
              fileName: 'LICENSE',
              source: readFileSync(
                join(this.environment.config.root, 'LICENSE'),
              ),
            })
            const notices = [...packages]
              .map(([root, files]) => packageNotice(root, files))
              .sort()
            this.emitFile({
              type: 'asset',
              fileName: 'THIRD-PARTY-NOTICES.txt',
              source: notices.join('\n\n') + '\n',
            })
          }
        },
      },
    }
  }
  return { client: plugin(false), worker: () => [plugin(true)] }
}
