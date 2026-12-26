---
'horizon-listener': patch
---

Emit `RawContractEvent.contractId` as a string in `RpcEventSource`. The Stellar
SDK returns a `Contract` object from `getEvents`; it is now converted with
`contractId()` so webhook payloads contain the `C…` address and listener
ordering lanes group by address instead of object identity.
