---
'sanctions-oracle': patch
---

Live CLI syncs now require an explicit provider (`--csv`, `--provider-module`, or `--mock`). Dry runs and `--plan` may still use the mock provider by default. The active provider is printed at startup, and live runs that omit a provider fail with exit code 1.
