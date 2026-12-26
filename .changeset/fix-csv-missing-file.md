---
"sanctions-oracle": patch
---

Make CsvSanctionsProvider throw when its configured CSV file is missing by default. Add an allowMissing option to preserve the previous warning-and-continue behaviour.
