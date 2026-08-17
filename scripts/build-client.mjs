#!/usr/bin/env node
/**
 * build-client.mjs — bundle the browser half into the DSH client-bundle
 * format and write lib/client.js.
 *
 * The DSH module loader expects each plugin's client export to be a classic
 * script that calls:
 *   window.__ModuleLoader__.load({ id, factory: (require) => {...} })
 * The factory receives the loader's `require` (platform seed words such as
 * react / react/jsx-runtime resolve through it) and returns the plugin's
 * module exports (`apply`, `inject`, …).
 *
 * esbuild compiles src/client/index.tsx (JSX automatic runtime, externals
 * kept as require calls) to a CJS body; we wrap that body inside the factory
 * with the same `module`/`exports` scaffolding the shipped plugins use.
 *
 * Usage: node scripts/build-client.mjs
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const esbuildBin = join(root, 'node_modules', '.bin', 'esbuild');
const rawOut = join(root, 'build', 'client.raw.js');
const libClient = join(root, 'lib', 'client.js');

if (!existsSync(esbuildBin)) {
  console.error('esbuild not installed — run: pnpm install (or npm install) in the plugin dir first');
  process.exit(1);
}

mkdirSync(dirname(rawOut), { recursive: true });
mkdirSync(dirname(libClient), { recursive: true });

execFileSync(
  esbuildBin,
  [
    join(root, 'src', 'client', 'index.tsx'),
    '--bundle',
    '--format=cjs',
    '--platform=browser',
    '--target=es2020',
    '--jsx=automatic',
    '--external:react',
    '--external:react/jsx-runtime',
    '--external:@deepseek-ai/*',
    `--outfile=${rawOut}`,
  ],
  { cwd: root, stdio: 'inherit' },
);

const raw = readFileSync(rawOut, 'utf8');
const wrapped = `window.__ModuleLoader__.load({
	id: "dsh-plugin-desktop-pet",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
${raw
  .split('\n')
  .map((l) => '\t\t' + l)
  .join('\n')}
		return module.exports;
	}
});
`;

writeFileSync(libClient, wrapped);
console.log(
  `wrote ${libClient} (${(wrapped.length / 1024).toFixed(0)} KiB, raw bundle ${(raw.length / 1024).toFixed(0)} KiB)`,
);
