---
'sanctions-oracle': patch
---

- `syncSanctionsToDenylist`: no longer hangs when `maxDurationMs` elapses with a `concurrency` limit set.
- `syncSanctionsToDenylist`: checks run in parallel when `concurrency` is equal to or greater than the number of addresses.
- `syncSanctionsToDenylist`: a failed first denylist write no longer aborts the run. Writing stops after `maxConsecutiveWriteFailures` (default 5) failures in a row, and the run still throws if no write succeeds.
- CLI: the `--checkpoint` file is reset after a run without failed or unprocessed addresses, so later runs screen every address again.
