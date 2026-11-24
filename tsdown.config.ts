import { defineConfig } from 'tsdown'
import manifest from './package.json' with { type: 'json' }

const shared = new Set(['react', 'react/jsx-runtime', '@deepseek-ai/cordis'])

export default defineConfig([
  {
    name: 'image-studio-host',
    entry: { index: 'src/host/index.ts' },
    outDir: 'lib',
    format: 'esm',
    platform: 'node',
    target: 'node22',
    dts: false,
    clean: true,
    sourcemap: false,
    outputOptions: {
      entryFileNames: '[name].js',
    },
  },
  {
    name: 'image-studio-client',
    entry: { client: 'src/client/index.tsx' },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    dts: false,
    clean: false,
    sourcemap: true,
    minify: { compress: false, mangle: false },
    external: [...shared],
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    outputOptions: {
      entryFileNames: '[name].js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(manifest.name)}, factory: (require) => {`,
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
])
