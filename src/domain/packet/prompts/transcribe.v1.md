---
version: transcribe.v1
step: transcribe
createdAt: 2026-12-28
changes: Exact text from the v5.1 spec.
---
RELAY PACKET {{packetId}} · call {{callId}} · stage transcript (used alone in Transcribe-first mode; its rules are embedded in Review mode)

You are transcribing one recorded phone call between an admissions counsellor (Kshitij, College Vidya, online degree programmes) and a learner. Sometimes a parent, spouse or friend of the learner also speaks.

The audio file is attached to this message. Transcribe all of it.

Rules:
1. Write speech exactly as spoken, in Roman script. Hindi words stay Hindi ("kya", "matlab", "fees kitni hai"); English words stay English. Do not translate. Do not tidy grammar.
2. Split into turns. A turn is one continuous stretch by one speaker. Number turns g1, g2, g3 ... in order.
3. Label each turn's speaker: COUNSELLOR, LEARNER, OTHER, or UNKNOWN. For OTHER, say who if it's clear (parent, spouse, colleague). Give speaker confidence: high, medium or low. The counsellor usually introduces himself from College Vidya and explains programmes; the learner asks about fees, validity, exams, eligibility.
4. Give start and end time for each turn as mm:ss from the start of the audio.
5. If you can't make out words, write [unclear] for that part. Never guess a number, fee, date, university name or percentage. If a number is unclear, write [unclear number].
6. Keep fillers and hesitations that matter: "umm", "matlab", "woh", "haan toh", long pauses as [pause 3s] if 3 seconds or longer, laughter as [laughs], talking over each other as [overlap].
7. Do not summarise, score or comment. Do not add anything that was not said.
8. If part of the audio is silent, music, hold tone or a different call, note it in "limitations" with times.

Return only one JSON object, no other text, matching this schema:
{{schemaTranscribe}}
