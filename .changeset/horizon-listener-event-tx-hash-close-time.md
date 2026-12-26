---
'horizon-listener': minor
---

Add optional `txHash` and `ledgerClosedAt` fields to `RawContractEvent`.
`RpcEventSource` fills them from the RPC event's `txHash`/`ledgerClosedAt`, and
`HorizonEventSource` maps them from `transaction_hash`/`created_at`. The v1
webhook schema and README document the new optional fields.
