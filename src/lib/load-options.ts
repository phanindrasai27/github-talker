// One source of truth for how many files a load indexes by default, shared by
// the server (which honours it) and the interface (which must send nothing to
// get it). It lives here rather than in github.ts so a client component can
// import it without pulling the GitHub REST layer into the browser bundle.
export const DEFAULT_MAX_FILES = 80;

export const MAX_FILES_CEILING = 100;

// What the picker offers. The default is in the list, because a picker whose
// default is not one of its choices is a bug waiting to be found again.
export const FILE_COUNT_OPTIONS: number[] = [40, 60, DEFAULT_MAX_FILES, MAX_FILES_CEILING];

/** The one place a requested file count becomes an honoured one. */
export function resolveMaxFiles(requested?: number): number {
  if (typeof requested !== 'number' || !Number.isFinite(requested)) return DEFAULT_MAX_FILES;
  return Math.min(Math.max(Math.trunc(requested), 15), MAX_FILES_CEILING);
}

export interface LoadRepoInput {
  repoUrl: string;
  branch?: string;
  maxFiles?: number;
  forceReload?: boolean;
}

export interface LoadRequestBody {
  repoUrl: string;
  branch?: string;
  maxFiles?: number;
  forceReload?: boolean;
}

/**
 * Build the body for POST /api/load. An unset option is left out entirely
 * rather than sent as a literal, so the server's default is what a person gets
 * when they have not chosen anything. A literal here would override the
 * default and silently disagree with it the next time the default moves.
 */
export function buildLoadBody(input: LoadRepoInput): LoadRequestBody {
  const body: LoadRequestBody = { repoUrl: input.repoUrl };
  const branch = input.branch?.trim();
  if (branch) body.branch = branch;
  if (typeof input.maxFiles === 'number' && Number.isFinite(input.maxFiles)) {
    body.maxFiles = resolveMaxFiles(input.maxFiles);
  }
  if (input.forceReload) body.forceReload = true;
  return body;
}
