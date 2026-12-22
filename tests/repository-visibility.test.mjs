import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyPublicGitHubRepo, fetchGitHubRepoSnapshot } from '../src/lib/github.ts';

const fixture = {
  owner: { login: 'example-owner' },
  name: 'example-repo',
  full_name: 'example-owner/example-repo',
  default_branch: 'main',
};

for (const flags of [
  { visibility: 'private', private: true },
  { visibility: 'internal', private: true },
  { private: false },
  { visibility: 'public' },
  { visibility: 'public', private: true },
]) {
  test(`requires explicit public metadata: ${JSON.stringify(flags)}`, async (t) => {
    const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...fixture, ...flags }));
    await assert.rejects(
      fetchGitHubRepoSnapshot({ owner: fixture.owner.login, repo: fixture.name }),
      /only public github repositories with confirmed visibility/i,
    );
    assert.equal(request.mock.callCount(), 1);
  });
}

test('verified public metadata permits an unauthenticated tree request', async (t) => {
  const original = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = 'offline-test-value';
  t.after(() => {
    if (original === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = original;
  });
  const request = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.includes('/git/trees/')) {
      assert.equal(new Headers(options.headers).has('authorization'), false);
      return Response.json({ tree: [] });
    }
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer offline-test-value');
    return Response.json({ ...fixture, visibility: 'public', private: false });
  });
  const snapshot = await fetchGitHubRepoSnapshot({ owner: fixture.owner.login, repo: fixture.name });
  assert.equal(snapshot.metadata.repo, fixture.name);
  assert.equal(request.mock.callCount(), 2);
});

test('public check fails when GitHub does not return usable metadata', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json(null));
  await assert.rejects(verifyPublicGitHubRepo(fixture.owner.login, fixture.name), /confirmed visibility/i);
});
