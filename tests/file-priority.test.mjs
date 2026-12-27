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
  // Compare it against a path that differs only by being unnamed - same depth,
  // same extension, same size - so the 20 points the rule adds are the only
  // difference between the two scores. Comparing it against src/index.ts instead
  // spans 141 points that have nothing to do with this rule, and emptying the set
  // would leave the test green.
  assert.equal(
    scoreFilePriority('npm-shrinkwrap.json', 900),
    scoreFilePriority('other.json', 900) - 20,
    'the named lockfile loses exactly the 20 points the rule adds, and nothing else'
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

test('a lock file is caught by its ending, not by a list of names', () => {
  // isIndexableFile admits these two, so the rule can actually fire on them.
  assert.ok(
    scoreFilePriority('protocols/grades.lock.json', 900) < scoreFilePriority('protocols/grades.json', 900),
    'a project lock file named .lock.json ranks below the same file without the lock ending'
  );
  assert.ok(
    scoreFilePriority('config/thing.lock.yaml', 900) < scoreFilePriority('config/thing.yaml', 900),
    'a lock file with a yaml ending is caught too'
  );
});

test('test fixtures and workspace manifests are demoted, and a repository\'s own data is not', () => {
  assert.ok(
    scoreFilePriority('test/fixtures/orders.json', 5000) < scoreFilePriority('data/orders.json', 5000),
    'a fixture ranks below the same data outside a fixture directory'
  );
  assert.ok(
    scoreFilePriority('data/orders.fixture.json', 5000) < scoreFilePriority('data/orders.json', 5000),
    'a .fixture.json file ranks below the same data'
  );
  assert.ok(
    scoreFilePriority('packages/app/package.json', 900) < scoreFilePriority('packages/app/orders.json', 900),
    'a nested manifest ranks below a data file beside it'
  );
  assert.equal(
    scoreFilePriority('library/library.json', 983954),
    scoreFilePriority('library/library.json', 4000),
    'a repository\'s own large data file is not penalised for being large'
  );
});

test('a fixture under a test directory is demoted, at the same depth', () => {
  // Same depth and same name on both sides, so the 20 points the directory rule
  // adds are the only difference. Comparing across depths would pass without the
  // rule, which is the fault #23 was filed about.
  assert.equal(
    scoreFilePriority('test/data/orders.json', 5000),
    scoreFilePriority('other/data/orders.json', 5000) - 20,
    'test/ demotes by 20 and by nothing else'
  );
  // Only the directory names that carry no earlier penalty are used here: the
  // older rule already subtracts 45 for /test/, /tests/ and __tests__, so a
  // 20-point comparison against those would be measuring that rule instead. spec/
  // and e2e/ had no rule at all before this change.
  assert.equal(
    scoreFilePriority('spec/orders.json', 5000),
    scoreFilePriority('other/orders.json', 5000) - 20,
    'spec/ demotes by 20 and by nothing else'
  );
  assert.equal(
    scoreFilePriority('spec/data/orders.json', 5000),
    scoreFilePriority('other/data/orders.json', 5000) - 20,
    'spec/ demotes by 20 and by nothing else'
  );
  assert.equal(
    scoreFilePriority('e2e/data/orders.json', 5000),
    scoreFilePriority('other/data/orders.json', 5000) - 20,
    'e2e demotes by 20 and by nothing else'
  );
});

test('a vendored directory is caught at any depth', () => {
  assert.ok(
    scoreFilePriority('packages/app/third_party/widget.ts', 5000) <
      scoreFilePriority('packages/app/src/widget.ts', 5000)
  );
});
