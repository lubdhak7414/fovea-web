import * as esbuild from 'esbuild';
import { mkdirSync, cpSync, existsSync } from 'fs';
import { resolve } from 'path';

// Ensure output directories exist
mkdirSync('dist/server', { recursive: true });
mkdirSync('dist/extension', { recursive: true });

// 1. Build Node.js MCP Server & Bridge
await esbuild.build({
  entryPoints: ['src/mcp-server.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'esm',
  outfile: 'dist/server/index.js',
  external: ['@modelcontextprotocol/sdk', 'ws'],
  sourcemap: true,
  banner: {
    js: `import { createRequire as __createRequire } from 'module'; const require = __createRequire(import.meta.url);`,
  },
});

// 2. Build Extension Scripts (background + content + popup)
await esbuild.build({
  entryPoints: ['extension/background.ts', 'extension/content.ts', 'extension/popup.ts', 'extension/offscreen.ts', 'extension/console-hook.ts'],
  bundle: true,
  platform: 'browser',
  target: 'chrome111',
  outdir: 'dist/extension',
  sourcemap: true,
});

// 3. Copy static extension assets to dist
for (const file of ['manifest.json', 'manifest.firefox.json', 'popup.html', 'offscreen.html', 'icon16.png', 'icon48.png', 'icon128.png']) {
  const src = resolve(`extension/${file}`);
  const dest = resolve(`dist/extension/${file}`);
  if (existsSync(src)) cpSync(src, dest);
}

console.log('Build completed successfully.');
