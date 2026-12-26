---
'horizon-listener': patch
---

Serialize undecoded `ScVal` topics and values as base64 XDR strings by default.
`RpcEventSource` no longer emits `[object Object]` topics or SDK-internal ScVal
fields in webhook payloads; raw string inputs pass through unchanged.
