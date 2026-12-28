# GitHub Talker

A full-stack codebase intelligence workspace that lets you ingest, explore, and chat with any public GitHub repository using hybrid semantic retrieval and grounded line-numbered code citations.

GitHub Talker is one of eight repositories in the same family. Most of the others are tools for checking whether a change made a system worse; [Where to start](https://github.com/phanindrasai27/evidence) says which one to open.

## Features

- **Direct GitHub Ingestion**: Load any public repository by URL (`https://github.com/owner/repo` or `owner/repo`), with optional branch selection and configurable file indexing depth (`40`, `60`, or `100` priority files).
- **Hybrid Semantic + Lexical Retrieval**: Line-aware code chunking paired with Gemini embeddings (`gemini-embedding-2`) and symbol/path scoring so both architecture questions and exact function lookups return precise line ranges.
- **Streaming Grounded Chat**: Live token streaming via `gemini-4-hydrogen` over Server-Sent Events (SSE), complete with Markdown rendering, copyable code blocks, conversation memory, and clickable cited source snippets.
- **Interactive File Tree & Code Viewer**: Browse and filter the full repository file tree, inspect any file on demand with line numbers and citation highlighting, and pin specific files to focus follow-up chat questions.
- **Architectural Summary & Export**: Automatically generates a structured architectural overview, core components, design patterns, clickable key entry points, language breakdown, and Markdown export.

## Tech Stack

- **Framework**: Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS v4
- **AI & Retrieval**: `@google/genai` (`gemini-4-hydrogen` + `gemini-embedding-2`) running strictly server-side in Next.js API routes
- **Repository Access**: GitHub REST API & Raw Content CDN

## Local Development

1. Install dependencies:
   ```bash
   npm install
   ```

2. Configure environment variables in `.env.local`:
   ```bash
   GEMINI_API_KEY=your_gemini_api_key
   # Optional: public-read-only GitHub credential for metadata requests
   GITHUB_TOKEN=your_github_token
   ```

   Use no GitHub token or a read-only credential limited to public resources. In an older checkout without the visibility check, a token that can read private repositories can allow private repository information to reach the model provider. This version refuses private, internal, or unknown visibility before indexing. Repository tree and file requests do not carry the token. Files are read at a verified commit, and cached sessions are checked against GitHub's immutable repository ID. If a change in visibility or identity is detected, the app clears the affected session on a later request that reads the cached session. A cached session is a snapshot of the commit it was indexed at, and file links point at that commit. This cannot recall content already shown in the browser or sent to a provider.

3. Start the development server on port 3000:
   ```bash
   npm run dev
   ```

4. Build for production:
   ```bash
   npm run build
   npm start
   ```
