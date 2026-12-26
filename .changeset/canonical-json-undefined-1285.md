---
'sanctions-oracle': patch
---

Produce valid JSON from `canonicalJson` for undefined fields: undefined
properties are now omitted and undefined array items are written as `null`,
matching `JSON.stringify`. A report signed in memory keeps the same
canonical bytes after being serialised, saved and parsed back, so
`verifyReportSignature` succeeds across that round trip instead of failing
on reports with optional fields.
