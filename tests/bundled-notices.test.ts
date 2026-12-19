// @vitest-environment node
import { execFile } from 'node:child_process'
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { InspectedChunk } from './fixtures/inspect-bundle.config'

describe('production Pages bundle', () => {
  let out: string
  const read = (path: string) => readFileSync(path, 'utf8')
  let graph: InspectedChunk[]

  beforeAll(async () => {
    out = mkdtempSync(resolve('.notices-test-'))
    await promisify(execFile)(
      process.execPath,
      [
        'node_modules/vite/bin/vite.js',
        'build',
        '--config',
        'tests/fixtures/inspect-bundle.config.ts',
        '--configLoader',
        'runner',
        '--sourcemap',
        '--outDir',
        out,
      ],
      { env: { ...process.env, NODE_ENV: 'production' } },
    )
    graph = JSON.parse(read(join(out, 'inspected-chunks.json')))
  }, 60_000)

  afterAll(() => rmSync(out, { recursive: true, force: true }))

  it('ships the project LICENSE byte for byte', () => {
    expect(readFileSync(join(out, 'LICENSE'))).toEqual(readFileSync('LICENSE'))
  })

  it('fails the build when the project LICENSE is missing', async () => {
    const root = mkdtempSync(join(out, 'missing-license-'))
    writeFileSync(
      join(root, 'index.html'),
      '<!doctype html><title>Test</title>',
    )
    await expect(
      build({
        root,
        configFile: resolve('vite.config.ts'),
        logLevel: 'silent',
      }),
    ).rejects.toThrow(
      "ENOENT: no such file or directory, open '" + join(root, 'LICENSE') + "'",
    )
  })

  it('keeps analysis code and data out of the entry and its static imports', () => {
    function closure(roots: InspectedChunk[], dynamic = false) {
      const visited = new Set<InspectedChunk>()
      function visit(chunk: InspectedChunk) {
        if (visited.has(chunk)) return
        visited.add(chunk)
        for (const file of [
          ...chunk.imports,
          ...(dynamic ? chunk.dynamicImports : []),
        ]) {
          const imported = graph.find(
            (candidate) =>
              candidate.file === file && candidate.worker === chunk.worker,
          )
          if (!imported) throw new Error('Missing chunk: ' + file)
          visit(imported)
        }
      }
      roots.forEach(visit)
      return [...visited].flatMap((chunk) => chunk.modules)
    }
    const entry = graph.filter((chunk) => chunk.entry && !chunk.worker)
    expect(entry).toHaveLength(1)
    const initial = closure(entry)
    const lazy = closure(entry, true).filter((id) => !initial.includes(id))
    const workers = closure(
      graph.filter((chunk) => chunk.entry && chunk.worker),
    )
    for (const source of [
      '/src/core/rank.ts',
      '/src/core/normalize.ts',
      '/src/data/licenses.generated.ts',
    ]) {
      expect(
        initial.filter((id) => id.includes(source)),
        source,
      ).toEqual([])
      expect(
        lazy.some((id) => id.includes(source)),
        source,
      ).toBe(true)
      expect(
        workers.some((id) => id.includes(source)),
        source,
      ).toBe(true)
    }
    expect(
      initial.filter((id) =>
        /\/node_modules\/(?:@babel\/parser|@lezer\/cpp|diff-match-patch|mdast-util-from-markdown|parse5)\//.test(
          id,
        ),
      ),
    ).toEqual([])
  })

  it('ships upstream notices for the packages in each built Pages asset', () => {
    const notices = read(join(out, 'THIRD-PARTY-NOTICES.txt'))
    const sections = notices
      .split(/^===== /m)
      .slice(1)
      .map((section) => {
        const match =
          /^(.+)@([^@\n]+) =====\nBundled in: (.+)\n\n([\s\S]+)$/.exec(section)
        if (!match)
          throw new Error('Invalid package notice: ' + section.slice(0, 80))
        return match
      })
    const assets = readdirSync(join(out, 'assets'))
    const chunks = assets.filter((file) => file.endsWith('.js'))
    expect(chunks.some((file) => file.startsWith('rank-worker-'))).toBe(true)
    expect(chunks.some((file) => file.startsWith('index-'))).toBe(true)

    const expected = new Map<string, Set<string>>()
    function include(name: string, file: string) {
      const files = expected.get(name) ?? new Set<string>()
      files.add('assets/' + file)
      expected.set(name, files)
    }
    for (const file of chunks) {
      const { sources }: { sources: string[] } = JSON.parse(
        read(join(out, 'assets', file + '.map')),
      )
      for (const source of sources) {
        const path = source.split('node_modules/').at(-1)
        if (!path || path === source) continue
        const parts = path.split('/')
        include(parts.slice(0, path.startsWith('@') ? 2 : 1).join('/'), file)
      }
      // Vite and Rolldown's virtual runtime modules have no source map entries.
      const chunk = graph.find((item) => item.file === 'assets/' + file)!
      if (chunk.modules.some((id) => id.startsWith('\0vite/')))
        include('vite', file)
      if (chunk.modules.includes('\0rolldown/runtime.js'))
        include('rolldown', file)
    }
    const css = assets.filter((file) => file.endsWith('.css'))
    expect(css.length).toBeGreaterThan(0)
    for (const file of css) {
      if (read(join(out, 'assets', file)).includes('tailwindcss.com'))
        include('tailwindcss', file)
    }
    expect(expected.has('tailwindcss')).toBe(true)
    expect(sections.map(([, name]) => name).sort()).toEqual(
      [...expected.keys()].sort(),
    )
    for (const [, name, version, files, text] of sections) {
      expect(new Set(files.split(', ')), name).toEqual(expected.get(name))
      const root = join('node_modules', name)
      expect(version).toBe(JSON.parse(read(join(root, 'package.json'))).version)
      const license = readdirSync(root).find((file) =>
        /^license(?:\.md)?$/i.test(file),
      )
      expect(license, name).toBeDefined()
      const upstream = read(join(root, license!)).trim()
      if (name === 'vite') {
        expect(text.trim()).toBe(
          upstream
            .slice(0, upstream.indexOf('\n# Licenses of bundled dependencies'))
            .trim(),
        )
      } else {
        expect(text).toContain(upstream)
      }
      if (name === 'diff-match-patch')
        expect(text).toContain('Copyright 2018 The diff-match-patch Authors.')
    }
  })
})
