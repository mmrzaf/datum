import { build } from 'esbuild'

const externalNodeModules = {
  name: 'external-node-modules',
  setup(build) {
    build.onResolve({ filter: /.*/ }, (args) => {
      if (args.kind === 'entry-point') return
      if (args.path.startsWith('.') || args.path.startsWith('/')) return
      if (args.path.startsWith('@datum/')) return
      if (args.path.startsWith('node:')) return
      return { path: args.path, external: true }
    })
  },
}

const options = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: true,
  plugins: [externalNodeModules],
  logLevel: 'info',
}

await build({
  ...options,
  entryPoints: ['apps/server/src/main.ts'],
  outfile: 'apps/server/dist/server.js',
})
await build({
  ...options,
  entryPoints: ['apps/server/src/cli/migrate.ts'],
  outfile: 'apps/server/dist/migrate.js',
})
await build({
  ...options,
  entryPoints: ['apps/server/src/cli/seed.ts'],
  outfile: 'apps/server/dist/seed.js',
})
await build({
  ...options,
  entryPoints: ['apps/server/src/cli/integrity.ts'],
  outfile: 'apps/server/dist/integrity.js',
})
