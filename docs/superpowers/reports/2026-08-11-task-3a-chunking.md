# Task 3a: audio chunking report

## Scope

Added the isolated chunk range planning, ffmpeg splitting, cleanup, and
timestamp-only segment merge contract. No pipeline, provider fallback, job, or
existing-file changes are included.

## TDD evidence

The abandoned `chunks.ts` implementation was moved to a temporary directory
outside the worktree before the first focused run. The test suite failed at
module resolution for `./chunks.js` (`ERR_MODULE_NOT_FOUND`). The shell trap
restored the candidate implementation immediately after that run. The refined
focused suite then passed with seven tests.

## Behaviour verified

- 2,401 seconds produces ranges 0-1200, 1197-2397, and 2394-2401.
- Splitting passes the caller's `AbortSignal`, cleans on cancellation, and
  exposes an idempotent success-path cleanup function.
- Merge compares absolute timestamps only; repeated text is retained when it
  occurs outside the overlap, while overlap timestamps are emitted once.

## Final verification

- Focused non-watch suite: 1 file, 7 tests passed.
- Full non-watch suite: 16 files, 73 tests passed.
- Typecheck: `tsc --noEmit` passed.
- Diff whitespace checks passed for all three Task 3a files.

## NEEDS_WORK remediation

Reviewer regressions were added before the remediation implementation and the
focused suite was RED with four failures: exact 1,200-second planning,
retry-after-cleanup-failure, split-plus-cleanup failure reporting, and crossing
overlap clipping. The GREEN suite now has 17 passing tests.

- Later segments are clipped to the already emitted absolute timeline, so a
  1199-1201 segment following coverage through 1200 emits only 1200-1201.
- Cleanup is marked complete only after directory removal succeeds. A failed
  cleanup may be retried; a splitter error plus cleanup error is reported as an
  `AggregateError` containing both failures.
- Planning rejects zero, negative, NaN, and infinite durations; exact 1,200
  seconds creates one chunk, while 1,201 starts the overlap chunk at 1,197.
- Remediation verification: focused 17 tests passed; full non-watch suite 16
  files/83 tests passed; `tsc --noEmit` passed.

## Re-review remediation

New tests were added before this change. The focused suite was RED because the
previous merger advanced coverage to the full chunk boundary and clipped text
without a text-aware transformation; it also replaced cancellation with an
aggregate failure when cleanup failed.

- Merge coverage now consists only of actual emitted timestamp intervals.
  Fragmented earlier output leaves timestamp gaps available to later segments;
  a segment that overlaps any emitted interval is discarded intact rather than
  clipped, so its text is never mismatched to fabricated timestamps.
- When an aborted split also cannot clean up, the outward failure remains the
  `AbortError`. The cleanup failure is retained as best-effort `cleanupError`
  metadata; non-cancellation split and cleanup failures still use
  `AggregateError`.
- Re-review verification: focused non-watch suite passed; full non-watch suite
  16 files/90 tests passed; `tsc --noEmit` passed.
