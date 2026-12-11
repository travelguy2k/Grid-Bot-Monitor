/* global URL, console */
// Bundles the main and preload scripts and copies the built web app into dist/web.
import { build } from 'esbuild';
import { cp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
await rm(`${root}dist`, { recursive: true, force: true });
const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'] };
await build({ ...common, entryPoints: [`${root}src/main.ts`], outfile: `${root}dist/main.cjs` });
await build({ ...common, entryPoints: [`${root}src/preload.ts`], outfile: `${root}dist/preload.cjs` });
await cp(`${root}../web/dist`, `${root}dist/web`, { recursive: true });
console.log('desktop: built dist/');
