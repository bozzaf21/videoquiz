import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve('dist');
fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

// Copy static files (manifest, popup html/css, icons)
fs.copyFileSync('manifest.json', path.join(distDir, 'manifest.json'));
fs.copyFileSync('src/popup/popup.html', path.join(distDir, 'popup.html'));
fs.copyFileSync('src/popup/popup.css', path.join(distDir, 'popup.css'));

if (fs.existsSync('public/icons')) {
  fs.cpSync('public/icons', path.join(distDir, 'icons'), { recursive: true });
}

await Promise.all([
  esbuild.build({
    entryPoints: ['src/background/index.ts'],
    bundle: true,
    format: 'esm',
    target: 'chrome114',
    outfile: path.join(distDir, 'background.js'),
    minify: true,
  }),
  esbuild.build({
    entryPoints: ['src/content/index.ts'],
    bundle: true,
    format: 'iife',
    target: 'chrome114',
    outfile: path.join(distDir, 'content.js'),
    loader: { '.css': 'text' },
    minify: true,
  }),
  esbuild.build({
    entryPoints: ['src/popup/popup.ts'],
    bundle: true,
    format: 'esm',
    target: 'chrome114',
    outfile: path.join(distDir, 'popup.js'),
    minify: true,
  }),
]);

console.log('Built EchoLine Lookup Extension to extension/dist');
