import * as esbuild from 'esbuild';
import { mkdir, copyFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'dist');
const watch = process.argv.includes('--watch');

await mkdir(out, { recursive: true });

const copies = [
  ['src/renderer/index.html', 'dist/index.html'],
  ['src/renderer/styles.css', 'dist/styles.css'],
  ['node_modules/@xterm/xterm/css/xterm.css', 'dist/xterm.css'],
];

/**
 * Apple's SF Pro and SF Symbols are licensed for building Apple-platform UI,
 * so they cannot ship inside a Windows app. The font stack still asks for SF
 * first — a Mac will use the real thing — and these two OFL faces stand in
 * everywhere else: Inter for Latin (the closest widely-used SF Pro analogue)
 * and Pretendard for Hangul (drawn to match Apple SD Gothic Neo's metrics).
 */
const fonts = [
  ['node_modules/@fontsource/inter/files/inter-latin-400-normal.woff2', 'inter-400.woff2'],
  ['node_modules/@fontsource/inter/files/inter-latin-500-normal.woff2', 'inter-500.woff2'],
  ['node_modules/@fontsource/inter/files/inter-latin-600-normal.woff2', 'inter-600.woff2'],
  ['node_modules/pretendard/dist/web/static/woff2/Pretendard-Regular.woff2', 'pretendard-400.woff2'],
  ['node_modules/pretendard/dist/web/static/woff2/Pretendard-Medium.woff2', 'pretendard-500.woff2'],
  ['node_modules/pretendard/dist/web/static/woff2/Pretendard-SemiBold.woff2', 'pretendard-600.woff2'],
];

async function copyAll() {
  await mkdir(resolve(out, 'fonts'), { recursive: true });
  await Promise.all([
    ...copies.map(([from, to]) => copyFile(resolve(root, from), resolve(root, to))),
    ...fonts.map(([from, to]) => copyFile(resolve(root, from), resolve(out, 'fonts', to))),
  ]);
}

const options = {
  entryPoints: [resolve(root, 'src/renderer/app.js')],
  outfile: resolve(out, 'renderer.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome120',
  sourcemap: watch ? 'inline' : false,
  minify: !watch,
  logLevel: 'info',
};

await copyAll();

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log('[build] watching…');
} else {
  await esbuild.build(options);
  console.log('[build] done');
}
