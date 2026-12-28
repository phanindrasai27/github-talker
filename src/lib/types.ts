export interface RepoMetadata {
  repositoryId: number;
  commitSha: string;
  owner: string;
  repo: string;
  fullName: string;
  url: string;
  description: string;
  defaultBranch: string;
  branch: string;
  stars: number;
  forks: number;
  openIssues: number;
  language: string;
  license: string | null;
  topics: string[];
  updatedAt: string;
  homepage: string | null;
}

export interface TreeItem {
  path: string;
  name: string;
  type: 'blob' | 'tree';
  size: number;
  indexed: boolean;
  language: string;
}

export interface LanguageStat {
  files: number;
  bytes: number;
}

export interface RepoStats {
  totalFilesInTree: number;
  indexedFileCount: number;
  totalChunks: number;
  embeddedChunks: number;
  totalLines: number;
  totalBytes: number;
  // Files the load left out of the index, and their total size. Named in the
  // response and in the prompt so an answer can say a file was not loaded.
  skippedFileCount?: number;
  skippedBytes?: number;
  languageStats: Record<string, LanguageStat>;
}

export interface SkippedIndexFile {
  path: string;
  size: number;
  reason: 'total-size-budget' | 'file-limit';
}

export interface KeyFileInsight {
  path: string;
  role: string;
}

export interface RepoSummary {
  overview: string;
  architecture: string;
  keyComponents: string[];
  keyFiles: KeyFileInsight[];
  designPatterns: string[];
  suggestedQuestions: string[];
}

export interface CodeChunk {
  id: string;
  filePath: string;
  startLine: number;
  endLine: number;
  // Set only when the chunk is one window of a line longer than the cap:
  // 0-based character offsets within startLine, charEnd exclusive. The chunk's
  // content is exactly that slice, and startLine equals endLine.
  charStart?: number;
  charEnd?: number;
  language: string;
  content: string;
  embedding?: number[];
}

export interface RetrievedSource {
  id: string;
  filePath: string;
  startLine: number;
  endLine: number;
  charStart?: number;
  charEnd?: number;
  language: string;
  content: string;
  score: number;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources?: RetrievedSource[];
  focusedFile?: string;
  createdAt: number;
  error?: boolean;
}

export interface LoadedRepoResponse {
  repoKey: string;
  metadata: RepoMetadata;
  stats: RepoStats;
  summary: RepoSummary;
  tree: TreeItem[];
  skippedFiles?: SkippedIndexFile[];
  loadedAt: number;
  // Set on the answer to a request that arrived while a load of the same
  // repository was already running: this is that load's result, not a second
  // load of the same work.
  sharedLoad?: boolean;
}

export interface RepoSummaryListItem {
  repoKey: string;
  fullName: string;
  branch: string;
  description: string;
  language: string;
  stars: number;
  indexedFileCount: number;
  loadedAt: number;
}
