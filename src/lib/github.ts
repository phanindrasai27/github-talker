import { resolveMaxFiles } from './load-options';
import type { LanguageStat, RepoMetadata, TreeItem } from './types';

const GITHUB_API_BASE = 'https://api.github.com';
const GITHUB_RAW_BASE = 'https://raw.githubusercontent.com';

// How much file content one load may hold, in bytes, summed over the files it
// indexes. cadence at 6a73a05 - a repository of ordinary size with a large
// exercise catalogue - indexes 1,370,237 characters, so the default is about
// six times that: it never touches an ordinary repository, and it bounds a
// pathological one to roughly 2,700 chunks instead of letting a single load
// pull in hundreds of megabytes and fail with no explanation.
export const DEFAULT_MAX_INDEXED_BYTES = 8_000_000;

// At most this many left-out files are named in the load response and in the
// prompt; the counts always cover every one of them.
const MAX_REPORTED_SKIPPED_FILES = 25;

// How many files one load may index. This is not a size bound - the index budget
// above is - it bounds the fetch work a load does, one raw request per file.
// Measured on cadence at 6a73a05, 60 files displaced two source scripts to admit
// one data file; at 80 all three fit and the load uses 2.0 MB of the 8 MB budget.
// The value lives in load-options.ts so the interface sends nothing and gets it.
export { DEFAULT_MAX_FILES } from './load-options';

export interface SkippedIndexFile {
  path: string;
  size: number;
  reason: 'total-size-budget' | 'file-limit';
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  '.nuxt',
  '.svelte-kit',
  'dist',
  'build',
  'out',
  'coverage',
  'vendor',
  'venv',
  '.venv',
  '__pycache__',
  'target',
  '.idea',
  '.vscode',
  '.cache',
  'pods',
  'bower_components',
]);

const IGNORED_FILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'bun.lock',
  'cargo.lock',
  'poetry.lock',
  'composer.lock',
  'gemfile.lock',
  'go.sum',
  '.ds_store',
]);

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  ts: 'TypeScript',
  tsx: 'TypeScript',
  mts: 'TypeScript',
  cts: 'TypeScript',
  js: 'JavaScript',
  jsx: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  py: 'Python',
  go: 'Go',
  rs: 'Rust',
  java: 'Java',
  kt: 'Kotlin',
  kts: 'Kotlin',
  swift: 'Swift',
  rb: 'Ruby',
  php: 'PHP',
  cs: 'C#',
  cpp: 'C++',
  cc: 'C++',
  cxx: 'C++',
  c: 'C',
  h: 'C/C++',
  hpp: 'C++',
  scala: 'Scala',
  ex: 'Elixir',
  exs: 'Elixir',
  dart: 'Dart',
  vue: 'Vue',
  svelte: 'Svelte',
  html: 'HTML',
  htm: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  sass: 'Sass',
  less: 'Less',
  sql: 'SQL',
  graphql: 'GraphQL',
  gql: 'GraphQL',
  prisma: 'Prisma',
  json: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  toml: 'TOML',
  xml: 'XML',
  md: 'Markdown',
  mdx: 'Markdown',
  sh: 'Shell',
  bash: 'Shell',
  zsh: 'Shell',
  dockerfile: 'Dockerfile',
  makefile: 'Makefile',
  tf: 'Terraform',
  proto: 'Protobuf',
  r: 'R',
  lua: 'Lua',
  zig: 'Zig',
};

const CODE_FENCE_LANGUAGE_MAP: Record<string, string> = {
  TypeScript: 'typescript',
  JavaScript: 'javascript',
  Python: 'python',
  Go: 'go',
  Rust: 'rust',
  Java: 'java',
  Kotlin: 'kotlin',
  Swift: 'swift',
  Ruby: 'ruby',
  PHP: 'php',
  'C#': 'csharp',
  'C++': 'cpp',
  C: 'c',
  'C/C++': 'cpp',
  Scala: 'scala',
  Elixir: 'elixir',
  Dart: 'dart',
  Vue: 'vue',
  Svelte: 'svelte',
  HTML: 'html',
  CSS: 'css',
  SCSS: 'scss',
  SQL: 'sql',
  GraphQL: 'graphql',
  JSON: 'json',
  YAML: 'yaml',
  TOML: 'toml',
  XML: 'xml',
  Markdown: 'markdown',
  Shell: 'bash',
  Dockerfile: 'dockerfile',
  Makefile: 'makefile',
  Terraform: 'hcl',
  Protobuf: 'protobuf',
};

export interface ParsedGitHubUrl {
  owner: string;
  repo: string;
  branch?: string;
}

export function parseGitHubUrl(input: string): ParsedGitHubUrl {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Please enter a GitHub repository URL (e.g., https://github.com/honojs/hono).');
  }

  // Handle shorthand "owner/repo"
  const shorthandMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  if (shorthandMatch) {
    return { owner: shorthandMatch[1], repo: shorthandMatch[2] };
  }

  let normalized = trimmed;
  if (!/^https?:\/\//i.test(normalized)) {
    normalized = `https://${normalized}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error('Invalid URL format. Enter a GitHub link like https://github.com/owner/repo.');
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') {
    throw new Error('Only public github.com repository URLs are supported.');
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length < 2) {
    throw new Error('URL must include both owner and repository name (github.com/owner/repo).');
  }

  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/i, '');

  const validSegment = /^[A-Za-z0-9_.-]+$/;
  if (!validSegment.test(owner) || !validSegment.test(repo)) {
    throw new Error('Invalid GitHub owner or repository name.');
  }

  let branch: string | undefined;
  if ((segments[2] === 'tree' || segments[2] === 'blob') && segments[3]) {
    branch = decodeURIComponent(segments[3]);
  }

  return { owner, repo, branch };
}

export function detectLanguage(filePath: string): string {
  const lowerName = filePath.split('/').pop()?.toLowerCase() ?? '';
  if (lowerName === 'dockerfile' || lowerName.startsWith('dockerfile.')) {
    return 'Dockerfile';
  }
  if (lowerName === 'makefile') {
    return 'Makefile';
  }
  const ext = lowerName.includes('.') ? lowerName.split('.').pop() ?? '' : '';
  return EXTENSION_LANGUAGE_MAP[ext] ?? 'Text';
}

export function toCodeFenceLang(language: string): string {
  return CODE_FENCE_LANGUAGE_MAP[language] ?? 'text';
}

export function isIndexableFile(filePath: string, size: number): boolean {
  // A text file is not refused for its size: a repository's largest data file
  // is often the one a question is about, and dropping it silently made the
  // index answer from the files that remained. The chunker splits a long line
  // into windows, so a megabyte on one line is carried in full.
  if (size <= 0) return false;
  const parts = filePath.split('/');
  for (let i = 0; i < parts.length - 1; i++) {
    if (IGNORED_DIRS.has(parts[i].toLowerCase())) return false;
  }

  const fileName = parts[parts.length - 1].toLowerCase();
  if (IGNORED_FILES.has(fileName)) return false;
  if (fileName.endsWith('.min.js') || fileName.endsWith('.min.css') || fileName.endsWith('.map')) {
    return false;
  }
  if (fileName.startsWith('.') && !fileName.startsWith('.env.example') && !fileName.endsWith('.json') && !fileName.endsWith('.yml') && !fileName.endsWith('.yaml')) {
    return false;
  }

  if (fileName === 'dockerfile' || fileName === 'makefile' || fileName === 'readme') {
    return true;
  }
  const ext = fileName.includes('.') ? fileName.split('.').pop() ?? '' : '';
  return Boolean(EXTENSION_LANGUAGE_MAP[ext]);
}

export // Generated artifacts are demoted by name. This is the job a flat size penalty
// was doing by proxy, measured on three repositories: what it actually kept out
// was one generated docs page, while it also pushed every large source file and
// every large data file down the order regardless of what it was.
// Only names isIndexableFile actually admits belong here. Ten of the lock files
// a project can have (package-lock.json, yarn.lock, pnpm-lock.yaml, bun.lock,
// bun.lockb, composer.lock, poetry.lock, Cargo.lock, go.sum, Gemfile.lock) are
// already refused before scoring, and podfile.lock is refused by its extension,
// so a rule naming them could never fire. npm-shrinkwrap.json is the one that
// reaches the scorer today; a lock file that a project invents for itself is
// caught by shape in the rule below.
const GENERATED_FILE_NAMES = new Set(['npm-shrinkwrap.json']);

const VENDORED_DIR_NAMES = new Set(['vendor', 'third_party', 'third-party', 'external', 'bower_components']);

// Test fixtures and recorded snapshots: data a repository keeps to test with,
// not to answer questions from.
const FIXTURE_DIR_NAMES = new Set([
  'fixtures',
  '__fixtures__',
  'test',
  'tests',
  'spec',
  'specs',
  '__tests__',
  'e2e',
  'testdata',
  'test-data',
  'test_data',
  'snapshots',
  '__snapshots__',
  'mocks',
  '__mocks__',
]);

// Manifests and tool configuration: JSON and TOML that describe a build rather
// than carry a repository's data.
const MANIFEST_FILE_NAMES = new Set([
  'package.json',
  'bower.json',
  'composer.json',
  'manifest.json',
  'manifest.webmanifest',
  'tsconfig.json',
  'jsconfig.json',
  'renovate.json',
  'lerna.json',
  'nx.json',
  'turbo.json',
  'angular.json',
  'vercel.json',
  'netlify.toml',
  'deno.json',
  'deno.jsonc',
  'pyproject.toml',
  'setup.cfg',
]);

// Any file that calls itself a lock file, whatever a project named it:
// grades.lock.json, thing.lock.yaml, Cargo.lock.
const LOCK_FILE_SHAPE = /\.lock(\.(json|ya?ml|toml))?$/;

const FIXTURE_FILE_SHAPE = /\.(fixture|snapshot)\.json$/;

export function scoreFilePriority(filePath: string, size: number): number {
  const lower = filePath.toLowerCase();
  const depth = filePath.split('/').length;
  const fileName = lower.split('/').pop() ?? '';
  let score = 0;

  if (fileName === 'readme.md' || fileName === 'readme.mdx' || fileName === 'readme') {
    score += depth === 1 ? 150 : 60;
  }
  if (
    depth === 1 &&
    (fileName === 'package.json' ||
      fileName === 'pyproject.toml' ||
      fileName === 'requirements.txt' ||
      fileName === 'cargo.toml' ||
      fileName === 'go.mod' ||
      fileName === 'composer.json' ||
      fileName === 'dockerfile' ||
      fileName === 'makefile')
  ) {
    score += 130;
  }
  if (
    /^(index|main|app|server|client|cli|router|routes|schema|models|config|lib|mod|__init__)\./i.test(
      fileName
    )
  ) {
    score += 70;
  }
  if (/^(src|app|lib|core|pkg|server|api|pages|components|backend|packages)\//.test(lower)) {
    score += 55;
  }
  if (
    lower.includes('/test/') ||
    lower.includes('/tests/') ||
    lower.includes('__tests__') ||
    lower.includes('.test.') ||
    lower.includes('.spec.') ||
    lower.startsWith('examples/') ||
    lower.startsWith('benchmarks/')
  ) {
    score -= 45;
  }
  if (lower.startsWith('docs/') && fileName !== 'readme.md') {
    score -= 10;
  }
  // Prefer shallower files
  score -= depth * 4;
  // Generated, vendored, fixture and manifest files, named rather than guessed
  // from a file's size or from its being JSON at all: a repository's own data
  // file is the thing a question is often about, and a blanket penalty on
  // nested .json could not tell it from a fixture or a workspace manifest.
  const dirs = lower.split('/').slice(0, -1);
  if (
    GENERATED_FILE_NAMES.has(fileName) ||
    MANIFEST_FILE_NAMES.has(fileName) ||
    LOCK_FILE_SHAPE.test(fileName) ||
    FIXTURE_FILE_SHAPE.test(fileName) ||
    dirs.some((d) => VENDORED_DIR_NAMES.has(d) || FIXTURE_DIR_NAMES.has(d))
  ) {
    score -= 20;
  }
  // A built documentation page is output, not source, however large it is.
  if (/\.(html|htm)$/.test(fileName) && dirs.includes('docs')) {
    score -= 20;
  }
  // A file too small to answer anything: a 40-byte documentation stub, an empty
  // barrel, a placeholder. Measured on prometheus, removing this rule puts three
  // docs stubs of 37-42 bytes into the top 60 in place of a README and two real
  // source tools, so it earns its place - and it is the only size rule left.
  if (size < 80) score -= 15;

  return score;
}

function getGitHubHeaders(useToken: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'GitHub-Talker-Workspace/2.0',
  };
  if (useToken && process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return headers;
}

export interface GitHubRepoApiResponse {
  id: number;
  visibility?: string;
  private?: boolean;
  name: string;
  full_name: string;
  html_url: string;
  description: string | null;
  default_branch: string;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  language: string | null;
  license: { spdx_id?: string; name?: string } | null;
  topics?: string[];
  updated_at: string;
  homepage: string | null;
  owner: { login: string };
}

interface GitHubTreeApiResponse {
  tree: Array<{
    path: string;
    type: 'blob' | 'tree';
    size?: number;
  }>;
  truncated?: boolean;
}

export class RepositoryAccessError extends Error {
  readonly code = 'REPO_ACCESS_CHANGED';
  readonly repositoryId?: number;
  readonly branch?: string;

  constructor(message: string, repositoryId?: number, branch?: string) {
    super(message);
    this.repositoryId = repositoryId;
    this.branch = branch;
  }
}

// GitHub could not be asked, or answered ambiguously. Serving stops, but the cached
// record is kept: a 503 or a timeout is not evidence that the repository changed.
export class RepositoryCheckError extends Error {
  readonly code = 'REPO_CHECK_UNAVAILABLE';
}

export function isSafeRelativeFilePath(value: string): boolean {
  return !/[\\\x00-\x1f\x7f]/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

export function isSafeGitRef(value: string): boolean {
  return isSafeRelativeFilePath(value) && value !== '@' && !value.startsWith('-') &&
    !value.includes('..') && !value.includes('@{') && !/[\x00-\x20~^:?*\[]/.test(value) &&
    !value.endsWith('.') && value.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.lock'));
}

export function treeContainsFile(tree: TreeItem[], path: string): boolean {
  return isSafeRelativeFilePath(path) && tree.some((item) => item.type === 'blob' && item.path === path);
}

function isRepositorySegment(value: string): boolean {
  return /^[A-Za-z0-9_.-]+$/.test(value) && value !== '.' && value !== '..';
}

export async function requireSamePublicRepo(
  owner: string,
  repo: string,
  repositoryId: number,
  branch?: string
): Promise<void> {
  if (!Number.isSafeInteger(repositoryId) || repositoryId <= 0) {
    throw new RepositoryAccessError('Repository identity could not be confirmed. Reload it to continue.');
  }
  let verified: GitHubRepoApiResponse;
  try {
    verified = await verifyPublicGitHubRepo(owner, repo);
  } catch (err) {
    // The caller always knows which session it was checking, so a denial carries that
    // identity even though the check itself could not resolve it on a 404.
    if (err instanceof RepositoryAccessError) throw new RepositoryAccessError(err.message, repositoryId, branch);
    throw err;
  }
  if (verified.id !== repositoryId) {
    throw new RepositoryAccessError('The repository at this name changed. Reload it to start a new session.', repositoryId, branch);
  }
}

export async function verifyPublicGitHubRepo(
  owner: string,
  repo: string,
  deadlineMs = 5000
): Promise<GitHubRepoApiResponse> {
  if (!isRepositorySegment(owner) || !isRepositorySegment(repo)) {
    throw new RepositoryAccessError('Repository identity could not be confirmed.');
  }
  try {
    const repoRes = await fetch(`${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
      headers: getGitHubHeaders(true),
      cache: 'no-store',
      // A rename answers with a redirect and keeps the repository ID, so redirects are
      // followed and the ID comparison below still decides. An answer from another origin
      // is refused.
      redirect: 'follow',
      signal: AbortSignal.timeout(deadlineMs),
    });
    if (new URL(repoRes.url || `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`).origin !== GITHUB_API_BASE) {
      throw new RepositoryCheckError('GitHub answered from an unexpected address. Try again later.');
    }

    if (repoRes.status === 404) {
      throw new RepositoryAccessError('This repository is no longer available to the public. Reload it later or choose another.');
    }
    if (repoRes.status === 403 && repoRes.headers.get('x-ratelimit-remaining') === '0') {
      throw new RepositoryCheckError('GitHub rate limit prevented a public repository check. Try again later.');
    }
    // A 403 that carries retry-after, or says secondary rate limit, is GitHub throttling
    // us, not evidence about the repository: keep the cache. A plain 403, and a 451, are
    // GitHub refusing this repository, so those are denials.
    if (repoRes.status === 403) {
      const body = await repoRes.text().catch(() => '');
      if (repoRes.headers.has('retry-after') || /secondary rate limit/i.test(body)) {
        throw new RepositoryCheckError('GitHub is rate limiting public repository checks. Try again shortly.');
      }
      throw new RepositoryAccessError('GitHub refuses to serve this repository to the public. Reload it later or choose another.');
    }
    if (repoRes.status === 451) {
      throw new RepositoryAccessError('GitHub refuses to serve this repository to the public. Reload it later or choose another.');
    }
    if (!repoRes.ok) {
      throw new RepositoryCheckError('GitHub did not confirm this repository\'s visibility. Try again later.');
    }
    const repoData = (await repoRes.json().catch(() => { throw new RepositoryCheckError('GitHub returned an unreadable response. Try again later.'); })) as GitHubRepoApiResponse | null;
    if (repoData?.visibility !== 'public' || repoData.private !== false ||
        !Number.isSafeInteger(repoData.id) || repoData.id <= 0 ||
        typeof repoData.owner?.login !== 'string' || !isRepositorySegment(repoData.owner.login) ||
        typeof repoData.name !== 'string' || !isRepositorySegment(repoData.name)) {
      throw new RepositoryAccessError('Only public GitHub repositories with confirmed visibility and identity can be loaded.');
    }
    return repoData;
  } catch (err) {
    if (err instanceof RepositoryAccessError || err instanceof RepositoryCheckError) throw err;
    throw new RepositoryCheckError('GitHub could not be reached to confirm this repository. Try again later.');
  }
}

// A caller may hand over the metadata it already verified. It is only used when
// it names the repository being loaded; anything else is fetched again rather
// than trusted.
async function verifiedFor(
  verified: GitHubRepoApiResponse | undefined,
  owner: string,
  repo: string
): Promise<GitHubRepoApiResponse> {
  if (verified && verified.full_name.toLowerCase() === `${owner}/${repo}`.toLowerCase()) {
    return verified;
  }
  return verifyPublicGitHubRepo(owner, repo);
}

export async function fetchGitHubRepoSnapshot(params: {
  owner: string;
  repo: string;
  branch?: string;
  maxFiles?: number;
  maxIndexedBytes?: number;
  // The answer from verifyPublicGitHubRepo, when the caller already asked. A
  // load resolves its branch from it before any work starts, so passing it here
  // keeps that to one metadata call per load instead of two.
  verified?: GitHubRepoApiResponse;
}): Promise<{
  metadata: RepoMetadata;
  tree: TreeItem[];
  files: Array<{ path: string; language: string; content: string; size: number }>;
  languageStats: Record<string, LanguageStat>;
  skippedFiles: SkippedIndexFile[];
  skippedBytes: number;
}> {
  const { owner, repo } = params;
  const maxFiles = resolveMaxFiles(params.maxFiles);
  const maxIndexedBytes = Math.max(params.maxIndexedBytes ?? DEFAULT_MAX_INDEXED_BYTES, 1);
  const repoData = await verifiedFor(params.verified, owner, repo);
  const targetBranch = params.branch?.trim() || repoData.default_branch || 'main';
  if (!isSafeGitRef(targetBranch)) throw new Error('Invalid Git branch or ref.');
  const repoPath = `${encodeURIComponent(repoData.owner.login)}/${encodeURIComponent(repoData.name)}`;
  const publicRequest = () => ({ headers: getGitHubHeaders(false), cache: 'no-store' as const, redirect: 'error' as const, signal: AbortSignal.timeout(12000) });
  const revision = await fetch(`${GITHUB_API_BASE}/repos/${repoPath}/commits/${encodeURIComponent(targetBranch)}`, publicRequest());
  if (!revision.ok) throw new Error(`GitHub could not resolve the public ref (HTTP ${revision.status}).`);
  const resolved = (await revision.json()) as { sha?: string; commit?: { tree?: { sha?: string } } };
  const commitSha = resolved.sha;
  const treeSha = resolved.commit?.tree?.sha;
  if (!commitSha || !treeSha || !/^[a-f0-9]{40}$/i.test(commitSha) || !/^[a-f0-9]{40}$/i.test(treeSha)) {
    throw new Error('GitHub did not return a valid commit and tree for the requested ref.');
  }

  const treeRes = await fetch(`${GITHUB_API_BASE}/repos/${repoPath}/git/trees/${treeSha}?recursive=1`, publicRequest());

  if (treeRes.status === 404) {
    throw new Error(
      `Branch "${targetBranch}" was not found in ${owner}/${repo}. Default branch is "${repoData.default_branch}".`
    );
  }
  if (!treeRes.ok) {
    throw new Error(`Failed to fetch repository file tree (HTTP ${treeRes.status}).`);
  }

  const treeData = (await treeRes.json()) as GitHubTreeApiResponse;

  const rawBlobs = (treeData.tree ?? []).filter((entry) => {
    if (entry.type !== 'blob' || !isSafeRelativeFilePath(entry.path)) return false;
    const parts = entry.path.split('/');
    for (let i = 0; i < parts.length - 1; i++) {
      if (IGNORED_DIRS.has(parts[i].toLowerCase())) return false;
    }
    return true;
  });

  // Compute language stats across all text/code blobs in the tree
  const languageStats: Record<string, LanguageStat> = {};
  const candidates: Array<{ path: string; size: number; language: string; priority: number }> = [];

  for (const blob of rawBlobs) {
    const size = blob.size ?? 0;
    const language = detectLanguage(blob.path);
    if (language !== 'Text') {
      if (!languageStats[language]) {
        languageStats[language] = { files: 0, bytes: 0 };
      }
      languageStats[language].files += 1;
      languageStats[language].bytes += size;
    }
    if (isIndexableFile(blob.path, size)) {
      candidates.push({
        path: blob.path,
        size,
        language,
        priority: scoreFilePriority(blob.path, size),
      });
    }
  }

  candidates.sort((a, b) => b.priority - a.priority || a.path.localeCompare(b.path));

  // Take candidates in priority order while they fit the budget. A file that
  // does not fit is left out and named, never silently dropped: the answer has
  // to be able to say the file was not loaded rather than answer from what
  // remained. Skipping continues past a large file, so one huge blob does not
  // cost the rest of the repository its index.
  const selected: typeof candidates = [];
  const skippedAll: SkippedIndexFile[] = [];
  let indexedBytes = 0;
  for (const candidate of candidates) {
    if (selected.length >= maxFiles) {
      skippedAll.push({ path: candidate.path, size: candidate.size, reason: 'file-limit' });
      continue;
    }
    if (indexedBytes + candidate.size > maxIndexedBytes) {
      skippedAll.push({ path: candidate.path, size: candidate.size, reason: 'total-size-budget' });
      continue;
    }
    selected.push(candidate);
    indexedBytes += candidate.size;
  }
  // Name the biggest left-out files first: they are the ones a question is most
  // likely to depend on and the ones whose absence is least visible in an
  // answer assembled from what remained.
  const skippedFiles = [...skippedAll]
    .sort((a, b) => b.size - a.size)
    .slice(0, MAX_REPORTED_SKIPPED_FILES);
  const skippedBytes = skippedAll.reduce((sum, f) => sum + f.size, 0);
  const selectedSet = new Set(selected.map((c) => c.path));

  // Fetch file contents concurrently from raw.githubusercontent.com
  const fetchedFiles: Array<{ path: string; language: string; content: string; size: number }> = [];
  const concurrency = 8;

  for (let i = 0; i < selected.length; i += concurrency) {
    const batch = selected.slice(i, i + concurrency);
    const results = await Promise.all(
      batch.map(async (item) => {
        try {
          const content = await fetchRawFile(
            repoData.owner.login,
            repoData.name,
            commitSha,
            item.path
          );
          if (content === null || content.includes('\u0000')) {
            return null;
          }
          return {
            path: item.path,
            language: item.language,
            content,
            size: Buffer.byteLength(content, 'utf8'),
          };
        } catch {
          return null;
        }
      })
    );

    for (const r of results) {
      if (r) fetchedFiles.push(r);
    }
  }

  const actuallyIndexedSet = new Set(fetchedFiles.map((f) => f.path));

  // Build clean tree items (cap to 1500 blobs for UI responsiveness)
  const shown = rawBlobs.slice(0, 1500);
  const shownPaths = new Set(shown.map((blob) => blob.path));
  for (const item of selected) {
    if (!shownPaths.has(item.path)) {
      const blob = rawBlobs.find((b) => b.path === item.path);
      if (blob) { shown.push(blob); shownPaths.add(item.path); }
    }
  }
  const tree: TreeItem[] = shown.map((blob) => ({
    path: blob.path,
    name: blob.path.split('/').pop() ?? blob.path,
    type: 'blob',
    size: blob.size ?? 0,
    indexed: actuallyIndexedSet.has(blob.path) && selectedSet.has(blob.path),
    language: detectLanguage(blob.path),
  }));

  const metadata: RepoMetadata = {
    repositoryId: repoData.id,
    commitSha,
    owner: repoData.owner.login,
    repo: repoData.name,
    fullName: repoData.full_name,
    url: repoData.html_url,
    description: repoData.description ?? '',
    defaultBranch: repoData.default_branch,
    branch: targetBranch,
    stars: repoData.stargazers_count ?? 0,
    forks: repoData.forks_count ?? 0,
    openIssues: repoData.open_issues_count ?? 0,
    language: repoData.language ?? 'Mixed',
    license: repoData.license?.spdx_id || repoData.license?.name || null,
    topics: Array.isArray(repoData.topics) ? repoData.topics : [],
    updatedAt: repoData.updated_at,
    homepage: repoData.homepage || null,
  };

  return {
    metadata,
    tree,
    files: fetchedFiles,
    languageStats,
    skippedFiles,
    skippedBytes,
  };
}

export async function fetchSingleRawFile(
  metadata: RepoMetadata,
  tree: TreeItem[],
  filePath: string
): Promise<string | null> {
  if (!treeContainsFile(tree, filePath)) return null;
  await requireSamePublicRepo(metadata.owner, metadata.repo, metadata.repositoryId);
  return fetchRawFile(metadata.owner, metadata.repo, metadata.commitSha, filePath);
}

// The snapshot verifies metadata once, and raw reads never send the token.
async function fetchRawFile(
  owner: string,
  repo: string,
  commitSha: string,
  filePath: string
): Promise<string | null> {
  if (!isRepositorySegment(owner) || !isRepositorySegment(repo) || !/^[a-f0-9]{40}$/i.test(commitSha) || !isSafeRelativeFilePath(filePath)) return null;
  const encodedPath = filePath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const prefix = `/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${commitSha}/`;
  const url = new URL(prefix + encodedPath, GITHUB_RAW_BASE);
  if (url.origin !== GITHUB_RAW_BASE || !url.pathname.startsWith(prefix)) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'GitHub-Talker-Workspace/2.0' },
      signal: controller.signal,
      redirect: 'error',
      cache: 'no-store',
    });
    if (!res.ok) return null;
    // The full file, never a truncated copy: the indexer and the file viewer both
    // read through here, and a file cut at a fixed size is the silent-loss
    // defect the chunker and the size gate were fixed for. What a load can hold
    // is bounded per repository by the index budget below, which is reported.
    return await res.text();
  } finally {
    clearTimeout(timeout);
  }
}
