import { defineConfig, type Plugin } from 'vite'
import productionConfig from '../../vite.config'

export interface InspectedChunk {
  file: string
  entry: boolean
  worker: boolean
  imports: string[]
  dynamicImports: string[]
  modules: string[]
}

export default defineConfig((env) => {
  const config = productionConfig(env)
  const chunks: InspectedChunk[] = []
  function inspect(worker: boolean): Plugin {
    return {
      name: 'inspect-test-bundle',
      generateBundle(_, bundle) {
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== 'chunk') continue
          chunks.push({
            file: chunk.fileName,
            entry: chunk.isEntry,
            worker,
            imports: chunk.imports,
            dynamicImports: chunk.dynamicImports,
            modules: chunk.moduleIds.filter(
              (id) => chunk.modules[id].renderedLength > 0,
            ),
          })
        }
        if (!worker)
          this.emitFile({
            type: 'asset',
            fileName: 'inspected-chunks.json',
            source: JSON.stringify(chunks),
          })
      },
    }
  }
  return {
    ...config,
    plugins: [...(config.plugins ?? []), inspect(false)],
    worker: {
      ...config.worker,
      plugins: () => [...(config.worker?.plugins?.() ?? []), inspect(true)],
    },
  }
})
