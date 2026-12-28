# Contributing to GitHub Talker

GitHub Talker indexes a public GitHub repository and answers questions about it with
line-numbered citations. Next.js app router, TypeScript, Gemini on the server.

Bug reports, tests and small features are welcome. If you are picking your first issue,
look for `good first issue`.

**Where to start.** The open asks across this family, each with the command that decides it is done, are in [contributing.md](https://github.com/phanindrasai27/evidence/blob/main/contributing.md). This repository's own open asks are the issues labelled [`good first issue`](https://github.com/phanindrasai27/github-talker/labels/good%20first%20issue), and `kind:` and `size:` on each one say what it is and how long it should take.

## Set up

Node 22 and npm.

```bash
git clone https://github.com/phanindrasai27/github-talker.git
cd github-talker
npm install
```

One command from a fresh clone:

```bash
npm install && npm test
```

npm is the package manager here. The root lockfile is `package-lock.json`, so `npm ci` works
too and installs exactly the versions the tests were run against.

To run the app you need `GEMINI_API_KEY` in `.env.local`. Tests, lint and build do not: they
run with no environment at all.

```bash
npm test        # node --test, offline, fetch mocked
npm run lint    # tsc --noEmit && next lint
npm run build   # next build
```

`npm test` needs `npm install` to have run first; the tests import `next/server` and the
Gemini SDK through the app's own modules.

## What is where

```
src/app/api/    the four route handlers: chat, file, load, repos
src/lib/        github.ts (REST access and the visibility check), rag.ts (chunking and
                hybrid scoring), gemini.ts (embeddings and streaming), store.ts, types.ts
src/components/ the workspace UI
src/app/        the page and layout
tests/          node --test suites
```

## What a good pull request looks like

- One concern per pull request.
- Anything in `src/lib` comes with a test that fails before the change. Mock
  `globalThis.fetch` the way `tests/repository-visibility.test.mjs` does; the suite must stay
  offline and must never call GitHub or a model provider.
- A UI change comes with a screenshot.
- `npm test`, `npm run lint` and `npm run build` pass.

## Stacked pull requests

If this branch is stacked on another one, GitHub only moves the base to `main` when the base branch is
deleted. If the base branch survives its own merge, the pull request keeps pointing at it and would
merge into a branch that no longer feeds `main`. Check the base after the lower pull request merges:
the pull request header shows it, and it can be changed there.

## Two things that will get a pull request closed

- **Weakening the repository visibility check.** Private, internal and unknown repositories
  are refused before indexing on purpose, and the token is kept away from tree and file
  requests. A change that lets a private repository reach the model provider will not be
  merged.
- **A token with private-repo scope in the example config.** `.env.example` documents a
  public-read-only credential.

## Claiming an issue

Comment on the issue with what you plan to do before you start, so two people do not write
the same patch. If your plan changes once you are in the code, say so there.
