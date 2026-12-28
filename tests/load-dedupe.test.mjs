import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
// Only this repository's own source modules resolve extensionless relative imports.
const srcRoot = new URL('../src/', import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/lib/')) {
      return nextResolve(new URL(`../src/lib/${specifier.slice(6)}.ts`, import.meta.url).href, context);
    }
    if (specifier === 'next/server') return nextResolve('next/server.js', context);
    if (specifier.startsWith('./') && !/\.[a-z]+$/.test(specifier) && (context.parentURL ?? '').startsWith(srcRoot))
      return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
});
const { POST: postLoad } = await import('../src/app/api/load/route.ts');
const { buildRepoKey, getPublicRepo } = await import('../src/lib/store.ts');

// The route has no in-flight state of its own before #28. These tests hold one
// load inside the provider call, start a second for the same repository, and
// count what the two of them did: the embedding path entered once, one write to
// the session cache, one tree fetch. Removing the guard in load-inflight.ts
// turns each of them red.

const commitSha = 'a'.repeat(40);
const newerSha = 'b'.repeat(40);
const treeSha = 'c'.repeat(40);
const fixture = {
  id: 101,
  owner: { login: 'example-owner' },
  name: 'example-repo',
  full_name: 'example-owner/example-repo',
  default_branch: 'main',
  visibility: 'public',
  private: false,
};
const summaryJson = JSON.stringify({
  overview: 'Synthetic overview',
  architecture: 'Synthetic architecture',
  keyComponents: [],
  keyFiles: [],
  designPatterns: [],
  suggestedQuestions: [],
});

// Counts writes to the session cache. saveRepo deletes and sets one entry, so a
// set is one save of a loaded repository.
class CountingStore extends Map {
  constructor() {
    super();
    this.sets = 0;
  }
  set(key, value) {
    this.sets += 1;
    return super.set(key, value);
  }
}

function memory(t) {
  const store = new CountingStore();
  globalThis.__githubTalkerVerifiedStore = store;
  t.after(() => {
    delete globalThis.__githubTalkerVerifiedStore;
    delete globalThis.__githubTalkerStore;
    delete globalThis.__githubTalkerInflightLoads;
    delete globalThis.__githubTalkerLoadOrder;
  });
  return store;
}

function request(body) {
  return new Request('http://localhost/api/load', { method: 'POST', body: JSON.stringify(body) });
}

// One request whose body is released by the test, so a second request can be
// seen to have attached to a load that is already running.
function gatedRequest(body) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  return { request: { json: () => gate }, release: () => release(body) };
}

// A GitHub and Gemini answer for one load. `onEmbed` decides when the embedding
// call returns, which is where a load is held so a second one can start.
function provider(state) {
  return async (url) => {
    const target = String(url);
    if (target.startsWith('https://api.github.com/')) {
      if (target.includes('/commits/')) {
        state.commitCalls += 1;
        return Response.json({ sha: state.sha ?? commitSha, commit: { tree: { sha: treeSha } } });
      }
      if (target.includes('/git/trees/')) {
        state.treeCalls += 1;
        return Response.json({ tree: [{ path: 'src/demo.ts', type: 'blob', size: 100 }] });
      }
      state.metadataCalls += 1;
      return Response.json(state.visibility === 'private'
        ? { ...fixture, visibility: 'private', private: true }
        : fixture);
    }
    if (target.startsWith('https://raw.githubusercontent.com/')) {
      state.rawCalls += 1;
      return new Response('export const demo = 1;\n');
    }
    if (target.includes(':batchEmbedContents')) {
      state.embedCalls += 1;
      return state.onEmbed(state.embedCalls);
    }
    if (target.includes(':generateContent')) {
      state.summaryCalls += 1;
      return Response.json({
        candidates: [{ content: { parts: [{ text: summaryJson }] }, finishReason: 'STOP' }],
      });
    }
    throw new Error(`unexpected request to ${target}`);
  };
}

function counters(extra = {}) {
  return {
    commitCalls: 0,
    treeCalls: 0,
    rawCalls: 0,
    metadataCalls: 0,
    embedCalls: 0,
    summaryCalls: 0,
    onEmbed: async () => Response.json({ embeddings: [{ values: [0.5] }] }),
    ...extra,
  };
}

test('a second request during a load of the same repository shares it instead of repeating it', async (t) => {
  process.env.GEMINI_API_KEY = 'offline-test-value';
  const store = memory(t);
  let releaseEmbed;
  let embedEntered;
  const held = new Promise((resolve) => { releaseEmbed = resolve; });
  const entered = new Promise((resolve) => { embedEntered = resolve; });
  const state = counters({
    onEmbed: async (n) => {
      if (n === 1) {
        embedEntered();
        await held;
      }
      return Response.json({ embeddings: [{ values: [0.5] }] });
    },
  });
  t.mock.method(globalThis, 'fetch', provider(state));

  const first = postLoad(request({ repoUrl: 'example-owner/example-repo' }));
  await entered;

  const second = gatedRequest({ repoUrl: 'example-owner/example-repo' });
  const secondResponse = postLoad(second.request);
  second.release();
  // Flush the microtasks the released body queues, so the second request is
  // inside the route before the first load is allowed to finish.
  await new Promise((resolve) => setImmediate(resolve));

  releaseEmbed();
  const [firstRes, secondRes] = await Promise.all([first, secondResponse]);
  const firstBody = await firstRes.json();
  const secondBody = await secondRes.json();

  assert.equal(firstRes.status, 200);
  assert.equal(secondRes.status, 200);
  assert.equal(secondBody.repoKey, firstBody.repoKey);

  assert.equal(state.embedCalls, 1, 'the embedding path is entered once for one repository');
  assert.equal(state.summaryCalls, 1, 'the summary is asked for once');
  assert.equal(state.treeCalls, 1, 'the tree is fetched once');
  assert.equal(state.rawCalls, 1, 'the files are fetched once');
  assert.equal(store.sets, 1, 'the session cache is written once');
  assert.equal(secondBody.sharedLoad, true, 'the second answer says it shared a load');
  assert.equal(firstBody.sharedLoad, undefined, 'the load that did the work is not marked shared');
  assert.ok(await getPublicRepo(buildRepoKey(fixture.id, 'main')));
});

test('a load that started first cannot put its older snapshot over the newer record', async (t) => {
  process.env.GEMINI_API_KEY = 'offline-test-value';
  const store = memory(t);
  let releaseEmbed;
  let embedEntered;
  const held = new Promise((resolve) => { releaseEmbed = resolve; });
  const entered = new Promise((resolve) => { embedEntered = resolve; });
  const state = counters({
    onEmbed: async (n) => {
      if (n === 1) {
        embedEntered();
        await held;
      }
      return Response.json({ embeddings: [{ values: [0.5] }] });
    },
  });
  // The first load reads the older commit; the second, which starts later and
  // finishes first, reads the newer one.
  let commits = 0;
  const base = provider(state);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).includes('/commits/')) {
      commits += 1;
      state.commitCalls += 1;
      const sha = commits === 1 ? commitSha : newerSha;
      return Response.json({ sha, commit: { tree: { sha: treeSha } } });
    }
    return base(url, options);
  });

  // Different file counts, so these are two loads rather than one shared load.
  const slow = postLoad(request({ repoUrl: 'example-owner/example-repo', maxFiles: 40 }));
  await entered;
  const quickRes = await postLoad(request({ repoUrl: 'example-owner/example-repo', maxFiles: 80 }));
  assert.equal(quickRes.status, 200);
  releaseEmbed();

  const slowRes = await slow;
  assert.equal(slowRes.status, 200);

  const stored = await getPublicRepo(buildRepoKey(fixture.id, 'main'));
  assert.ok(stored, 'a record is kept');
  assert.equal(stored.metadata.commitSha, newerSha, 'the record kept is the newer snapshot, not the last to finish');
  assert.equal(store.sets, 1, 'the older load does not write over the newer record');
  // The load that lost the race still answers with what it read; the session
  // keeps the newer record, and the client discards a stale response anyway.
  assert.equal((await slowRes.json()).metadata.commitSha, commitSha);
});

test('a second request shares a load that ends in a refusal, and nothing is cached', async (t) => {
  process.env.GEMINI_API_KEY = 'offline-test-value';
  const store = memory(t);
  let releaseEmbed;
  let embedEntered;
  const held = new Promise((resolve) => { releaseEmbed = resolve; });
  const entered = new Promise((resolve) => { embedEntered = resolve; });
  const state = counters({
    onEmbed: async () => {
      embedEntered();
      await held;
      return Response.json({ embeddings: [{ values: [0.5] }] });
    },
  });
  t.mock.method(globalThis, 'fetch', provider(state));

  const first = postLoad(request({ repoUrl: 'example-owner/example-repo' }));
  await entered;

  const second = gatedRequest({ repoUrl: 'example-owner/example-repo' });
  const secondResponse = postLoad(second.request);
  second.release();
  await new Promise((resolve) => setImmediate(resolve));

  // The repository goes private while both requests are on the same load, so
  // the check after the provider calls refuses for both of them.
  state.visibility = 'private';
  releaseEmbed();

  const [firstRes, secondRes] = await Promise.all([first, secondResponse]);
  for (const res of [firstRes, secondRes]) {
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'REPO_ACCESS_CHANGED');
  }
  assert.equal(store.sets, 0, 'a refused load caches nothing');
  assert.equal(state.embedCalls, 1, 'the shared load still asked the provider once');
  assert.equal(state.treeCalls, 1);
});

test('the two ways a person names a repository are one load, not two', async (t) => {
  process.env.GEMINI_API_KEY = 'offline-test-value';
  const store = memory(t);
  let releaseEmbed;
  let embedEntered;
  const held = new Promise((resolve) => { releaseEmbed = resolve; });
  const entered = new Promise((resolve) => { embedEntered = resolve; });
  const state = counters({
    onEmbed: async (n) => {
      if (n === 1) {
        embedEntered();
        await held;
      }
      return Response.json({ embeddings: [{ values: [0.5] }] });
    },
  });
  t.mock.method(globalThis, 'fetch', provider(state));

  // `owner/repo` resolves to the default branch, which is main here, so this and
  // the request below are the same piece of work.
  const first = postLoad(request({ repoUrl: 'example-owner/example-repo' }));
  await entered;

  const second = gatedRequest({ repoUrl: 'https://github.com/example-owner/example-repo/tree/main' });
  const secondResponse = postLoad(second.request);
  second.release();
  await new Promise((resolve) => setImmediate(resolve));

  releaseEmbed();
  const [firstRes, secondRes] = await Promise.all([first, secondResponse]);
  const secondBody = await secondRes.json();

  assert.equal(firstRes.status, 200);
  assert.equal(secondRes.status, 200);
  assert.equal(secondBody.sharedLoad, true, 'the second name for the repository shared the load');
  assert.equal(state.treeCalls, 1, 'the tree is fetched once for one repository');
  assert.equal(state.rawCalls, 1);
  assert.equal(state.embedCalls, 1, 'the embedding path is entered once for one repository');
  assert.equal(state.summaryCalls, 1);
  assert.equal(store.sets, 1, 'the session cache is written once');
});

test('loads for two branches of one repository do not share work or answers', async (t) => {
  process.env.GEMINI_API_KEY = 'offline-test-value';
  const store = memory(t);
  let releaseMainEmbed;
  let mainEmbedEntered;
  const heldMain = new Promise((resolve) => { releaseMainEmbed = resolve; });
  const mainEntered = new Promise((resolve) => { mainEmbedEntered = resolve; });
  const state = counters({
    onEmbed: async (n) => {
      if (n === 1) {
        mainEmbedEntered();
        await heldMain;
      }
      return Response.json({ embeddings: [{ values: [0.5] }] });
    },
  });
  t.mock.method(globalThis, 'fetch', provider(state));

  const mainLoad = postLoad(request({ repoUrl: 'example-owner/example-repo', branch: 'main' }));
  await mainEntered;

  const dev = gatedRequest({ repoUrl: 'example-owner/example-repo', branch: 'dev' });
  const devLoad = postLoad(dev.request);
  dev.release();
  // Let the second request finish repository verification and reach the load key
  // while main is still held in the embedding call.
  for (let i = 0; i < 20 && state.metadataCalls < 3; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(state.metadataCalls >= 3, 'the second branch request verified the repository');
  await new Promise((resolve) => setImmediate(resolve));

  releaseMainEmbed();
  const [mainRes, devRes] = await Promise.all([mainLoad, devLoad]);
  const [mainBody, devBody] = await Promise.all([mainRes.json(), devRes.json()]);

  assert.equal(mainRes.status, 200);
  assert.equal(devRes.status, 200);
  assert.equal(mainBody.metadata.branch, 'main');
  assert.equal(devBody.metadata.branch, 'dev');
  assert.equal(mainBody.sharedLoad, undefined);
  assert.equal(devBody.sharedLoad, undefined, 'the dev request started its own load');
  assert.equal(state.commitCalls, 2, 'each branch resolves its own commit');
  assert.equal(state.treeCalls, 2, 'each branch fetches its own tree');
  assert.equal(state.embedCalls, 2, 'each branch enters the embedding path');
  assert.equal(state.summaryCalls, 2);
  assert.equal(store.sets, 2, 'each branch writes its own session record');
});

test('a later load that fails does not empty a session an earlier load filled', async (t) => {
  process.env.GEMINI_API_KEY = 'offline-test-value';
  const store = memory(t);
  let releaseEmbed;
  let embedEntered;
  const held = new Promise((resolve) => { releaseEmbed = resolve; });
  const entered = new Promise((resolve) => { embedEntered = resolve; });
  const state = counters({
    onEmbed: async (n) => {
      if (n === 1) {
        embedEntered();
        await held;
      }
      return Response.json({ embeddings: [{ values: [0.5] }] });
    },
  });
  // The second load's tree is empty, so it is refused after it has claimed the
  // session key and before it writes anything.
  let trees = 0;
  const base = provider(state);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).includes('/git/trees/')) {
      trees += 1;
      if (trees === 2) {
        state.treeCalls += 1;
        return Response.json({ tree: [] });
      }
    }
    return base(url, options);
  });

  const slow = postLoad(request({ repoUrl: 'example-owner/example-repo', maxFiles: 40 }));
  await entered;
  const refused = await postLoad(request({ repoUrl: 'example-owner/example-repo', maxFiles: 80 }));
  assert.equal(refused.status, 400, 'the load that started later is the one that fails');
  releaseEmbed();

  const slowRes = await slow;
  assert.equal(slowRes.status, 200);
  const stored = await getPublicRepo(buildRepoKey(fixture.id, 'main'));
  assert.ok(stored, 'the load that finished keeps its record when the later one wrote nothing');
  assert.equal(stored.metadata.commitSha, commitSha);
  assert.equal(store.sets, 1);
});

test('the start-order record is dropped once nothing is running for a repository', async (t) => {
  process.env.GEMINI_API_KEY = 'offline-test-value';
  memory(t);
  const state = counters();
  t.mock.method(globalThis, 'fetch', provider(state));

  const res = await postLoad(request({ repoUrl: 'example-owner/example-repo' }));
  assert.equal(res.status, 200);
  assert.equal(globalThis.__githubTalkerLoadOrder.size, 0, 'no entry is kept for a finished load');
  assert.equal(globalThis.__githubTalkerInflightLoads.size, 0);
});
