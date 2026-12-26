---
'horizon-listener': patch
---

Keep polling when a single event cannot be decoded with `decode: 'native'`.
`RpcEventSource` now catches decode errors per event, logs a warning, counts an
`event_decode` failure, and emits that event with base64 XDR topics/value plus a
`decodeError` marker so the page and cursor still advance.
