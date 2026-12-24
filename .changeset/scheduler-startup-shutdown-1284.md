---
'sanctions-oracle': patch
---

Run the scheduled sync at startup and support shutdown: `runScheduler` gained
`runImmediately` and `signal` options, and the CLI now forwards SIGINT and
SIGTERM to the scheduler's `AbortSignal`. A fresh deployment screens
addresses right away instead of after one full `--every` interval, a
shutdown lets the in-flight sync finish, releases the lock file and exits
instead of postponing the next run again.
