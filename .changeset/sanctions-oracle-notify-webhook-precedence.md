---
'sanctions-oracle': patch
---

`--notify-webhook` now takes precedence over `SANCTIONS_ORACLE_NOTIFY_WEBHOOK`; the environment variable is used only when the flag is not passed. The help text documents the precedence.
