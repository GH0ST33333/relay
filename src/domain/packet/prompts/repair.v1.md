---
version: repair.v1
step: repair
createdAt: 2026-12-28
changes: Exact text from the v5.1 spec.
---
RELAY PACKET {{packetId}} · call {{callId}} · repair for stage {{stage}}

Return only the replacement section named below, as valid JSON with the exact packet identifiers. Keep accepted turn IDs. Use only the supplied turns. Fix exactly these validation errors:
{{errors}}
If the evidence can't support an item, withdraw it or mark it unknown as the schema allows. Never invent a quote, number or timestamp to pass validation.

SECTION: {{section}}
SCHEMA: {{sectionSchema}}
