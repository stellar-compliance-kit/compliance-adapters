---
'@compliance-adapters/backoff': patch
---

Count time spent inside the operation towards `retryWithBackoff`'s
`maxElapsedMs` budget. Elapsed time is now measured with a monotonic clock
from the first attempt (injectable via the new `now` option) instead of only
summing backoff delays, so slow failures such as timeouts stop retrying once
the total duration budget is spent. Delay-only accumulation is kept alongside
the clock measurement so existing deterministic tests behave unchanged.
