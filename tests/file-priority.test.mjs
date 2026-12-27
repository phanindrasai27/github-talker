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
const { scoreFilePriority } = await import('../src/lib/github.ts');

// The ranking decides what a default load indexes, so these pin what it is
// allowed to consider: what a file is, never how big it is.
test('a large source file is not ranked below a small one', () => {
  assert.equal(
    scoreFilePriority('src/generated/client.ts', 400000),
    scoreFilePriority('src/generated/client.ts', 1000),
    'size alone must not change a source file\'s priority'
  );
  assert.equal(
    scoreFilePriority('core/src/main/resources/catalog.json', 103233),
    scoreFilePriority('core/src/main/resources/catalog.json', 1000),
    'size alone must not change a data file\'s priority'
  );
});

test('a stub too small to answer anything is demoted, at the boundary it claims', () => {
  // The only comparison that can see this rule is across its own threshold.
  assert.ok(
    scoreFilePriority('docs/index.md', 79) < scoreFilePriority('docs/index.md', 80),
    '79 bytes must rank below 80 on the same path'
  );
  assert.equal(
    scoreFilePriority('docs/index.md', 80),
    scoreFilePriority('docs/index.md', 4000),
    'above the threshold, size must not matter at all'
  );
});

test('generated and vendored artifacts are demoted by name', () => {
  // npm-shrinkwrap.json is the only lock file name isIndexableFile admits, so it
  // is the only one this rule can be tested on; the rest never reach scoring.
  assert.ok(
    scoreFilePriority('npm-shrinkwrap.json', 900000) < scoreFilePriority('src/index.ts', 900),
    'the one lockfile that reaches the scorer ranks below ordinary source'
  );
  assert.ok(
    scoreFilePriority('vendor/lib/thing.ts', 5000) < scoreFilePriority('src/thing.ts', 5000),
    'a vendored file ranks below the same file outside vendor'
  );
  assert.ok(
    scoreFilePriority('docs/index.html', 142678) < scoreFilePriority('site/index.html', 142678),
    'a built documentation page ranks below a page that is not under docs'
  );
  assert.ok(
    scoreFilePriority('docs/index.html', 142678) < scoreFilePriority('src/index.ts', 900),
    'a built documentation page ranks below source'
  );
});

test('a vendored directory is caught at any depth', () => {
  assert.ok(
    scoreFilePriority('packages/app/third_party/widget.ts', 5000) <
      scoreFilePriority('packages/app/src/widget.ts', 5000)
  );
});
