import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Only this repository's own source modules resolve extensionless relative imports.
const srcRoot = new URL('../src/', import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('./') && !/\.[a-z]+$/.test(specifier) && (context.parentURL ?? '').startsWith(srcRoot))
      return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
});
const { isIndexableFile } = await import('../src/lib/github.ts');

// Sizes below are the real ones measured on phanindrasai27/cadence at 6a73a05,
// the repository the size-gate issue was filed against.
test('a text file over 120 KB is indexable', () => {
  assert.equal(isIndexableFile('library/library.json', 983954), true, 'a 984 KB JSON file');
  assert.equal(isIndexableFile('protocols/protocols.json', 127410), true, 'a 127 KB JSON file');
  assert.equal(isIndexableFile('src/generated/client.ts', 400000), true, 'a 400 KB source file');
  assert.equal(isIndexableFile('docs/reference.md', 250000), true, 'a 250 KB markdown file');
});

test('the rules that are not about size still refuse a file', () => {
  assert.equal(isIndexableFile('node_modules/pkg/index.js', 100), false, 'an ignored directory');
  assert.equal(isIndexableFile('src/dist/bundle.js', 100), false, 'a nested ignored directory');
  assert.equal(isIndexableFile('public/app.min.js', 100), false, 'a minified bundle');
  assert.equal(isIndexableFile('public/app.js.map', 100), false, 'a source map');
  assert.equal(isIndexableFile('assets/logo.png', 100), false, 'an unknown extension');
  assert.equal(isIndexableFile('src/empty.ts', 0), false, 'an empty file');
});

test('a file that is small and ordinary is still indexable', () => {
  assert.equal(isIndexableFile('src/lib/rag.ts', 9000), true);
  assert.equal(isIndexableFile('README.md', 1200), true);
  assert.equal(isIndexableFile('package.json', 800), true);
});
