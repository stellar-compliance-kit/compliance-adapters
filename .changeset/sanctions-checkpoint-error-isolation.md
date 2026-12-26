---
'sanctions-oracle': patch
---

Checkpoint update failures no longer misreport completed denylist writes or
removals as failed. `syncSanctionsToDenylist` logs a warning and keeps the
address in `written`/`removed` only, so each address is reported once and a
resume run retries anything that was not checkpointed.
