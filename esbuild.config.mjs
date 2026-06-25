import * as esbuild from 'esbuild';
import { mkdirSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';

const watch = process.argv.includes('--watch');

mkdirSync('dist', { recursive: true });

const contentModules = [
  'constants-state.js',
  'dom-scrape.js',
  'prices-collection.js',
  'grid-filters.js',
  'grid-layout.js',
  'cart-ui.js',
  'grid-main.js',
  'badges.js',
  'observer.js'
];

function buildContentBundle() {
  const parts = contentModules.map((file) =>
    readFileSync(join('src/content/modules', file), 'utf8')
  );
  return `(function () {\n'use strict';\n${parts.join('\n')}\n})();\n`;
}

const contentBundlePlugin = {
  name: 'content-bundle',
  setup(build) {
    build.onResolve({ filter: /^content-bundle$/ }, () => ({ path: 'content-bundle', namespace: 'content-bundle' }));
    build.onLoad({ filter: /.*/, namespace: 'content-bundle' }, () => ({
      contents: buildContentBundle(),
      loader: 'js'
    }));
  }
};

const entryPoints = [
  'shared',
  'sets_map',
  'deal_tiers',
  'extension_settings',
  'cart_estimator',
  'cart_hook_page',
  'content',
  'orders',
  'options'
].map((name) => `src/entries/${name}.js`);

const buildOptions = {
  entryPoints,
  outdir: 'dist',
  outbase: 'src/entries',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome109'],
  sourcemap: true,
  logLevel: 'info',
  plugins: [contentBundlePlugin]
};

if (watch) {
  const ctx = await esbuild.context(buildOptions);
  await ctx.watch();
  console.log('Watching for changes…');
} else {
  await esbuild.build(buildOptions);
}
