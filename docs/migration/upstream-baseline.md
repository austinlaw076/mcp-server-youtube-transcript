# Upstream migration baseline

## Existing isolated worktree

This migration uses the pre-created isolated worktree; no second worktree was
created.

- Worktree: `/home/austin/.codex/worktrees/yt-transcript-mcp-auth0`
- Branch: `feat/auth0-remote-mcp-superset`
- Git directory: `/home/austin/.codex/mcp-servers/yt-transcript-mcp/.git/worktrees/yt-transcript-mcp-auth0`
- Common Git directory: `/home/austin/.codex/mcp-servers/yt-transcript-mcp/.git`
- Worktree HEAD at inspection: `6d3b09c33ecd2952b6597205c44efef1cfea112a`

The worktree git directory differs from the common Git directory, confirming
that the migration checkout is isolated from the original dirty checkout.

## Pinned upstream

- Upstream: `https://github.com/kimtaeyoon83/mcp-server-youtube-transcript.git`
- Pinned commit: `50b21f90884fc02a3c3f4adef587ba6c6f87be3b`

The pinned object is locally present and resolves to that exact commit. The
current branch contains the approved documentation commits on top of the pinned
commit; its merge base with the pinned commit is the pinned commit itself.

## Legacy evidence snapshot

Captured from the original checkout without modifying it:

- Evidence directory: `/home/austin/yt-transcript-mcp-legacy-evidence.bnZpry`
- Binary working-tree diff: `/home/austin/yt-transcript-mcp-legacy-evidence.bnZpry/legacy-working-tree.diff`
  (`sha256:1de45973b39e00bf31885f83e7902784bfd97586a0be68c9e6cf11dd698803e3`)
- Reproducible source archive: `/home/austin/yt-transcript-mcp-legacy-evidence.bnZpry/legacy-src-scripts.tar.zst`
  (`sha256:d435815ecd55221ecabb8fa7db6fa0f7d295285023e5f1181645df066b1d8012`)

The archive covers `src/` and `scripts/`, and was produced with sorted paths,
epoch timestamps, and numeric owner/group IDs. `zstd -t` and a tar listing both
completed successfully.

## Initial toolchain and checks

- Node.js: `v22.22.2`
- npm: `11.15.0`
- Migration worktree build: `npm run build` passed.
- Legacy test baseline: `npm test -- --run` passed (1 file, 2 tests).
