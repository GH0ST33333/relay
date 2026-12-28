/**
 * Every entity in Part 5 of the spec. Fields the spec needs but never gave a type are marked "added";
 * docs/decisions.md says why each one exists.
 */

/** Version of the record shapes below. Bump it together with a migration in infra/db.ts. */
export const SCHEMA_VERSION = 1

/** All times are ISO 8601 with offset, in Asia/Kolkata. */
export type Stamped = { createdAt: string; updatedAt: string; schemaVersion: number }

export type Speaker = "counsellor" | "learner" | "other" | "unknown"
export type EvidenceRole = "counsellor" | "learner" | "other"
export type Confidence = "high" | "medium" | "low"
export type Rating = 0 | 1 | 2 | 3 | 4
export type RatingStatus = "rated" | "na" | "unknown"
export type Route = "gemini_app" | "gemini_api"
export type TurnRef = { callId: string; turnId: string }

// ---------------------------------------------------------------- 5.1 Learner

export type LeadStage =
  | "new" | "counselled" | "warm" | "hot" | "lock_hot" | "payment" | "admission"
  | "ni" | "follow_up_ni" | "nr" | "rcb" | "lost" | "unknown"

export type ContactStateKind = "open" | "opt_out" | "pause" | "learner_initiative" | "channel_only"

export type ContactState = {
  state: ContactStateKind
  /** The only channel allowed when state is channel_only, e.g. "WhatsApp". */
  channel: string | null
  since: string
  source: TurnRef | "me"
  /** added: for a pause, the date I set. Relay never fills this in itself (§8.1). */
  resumeAt: string | null
}

export type Learner = Stamped & {
  id: string
  displayName: string | null
  alias: string
  phoneIndex: string | null
  phoneLast4: string | null
  lsqLeadId: string | null
  leadIndex: string | null
  programmeInterest: string[]
  universitiesDiscussed: string[]
  stage: LeadStage
  stageSource: "me" | "flow" | "inferred"
  tags: string[]
  contactState: ContactState
  notes: string
  linkedLearnerIds: string[]
  /** added: names and addresses I marked, to hide in any text sent to Gemini (§6.5). */
  hidden: { text: string; as: "LEARNER" | "ADDRESS" }[]
  /** added: contact cues I looked at and rejected, as "callId:turnId", so they aren't proposed again. */
  dismissedCues: string[]
}

// ---------------------------------------------------------------- 5.2 Call

export type CallPurpose =
  | "full_counselling" | "follow_up" | "fee_clarification" | "document_or_admin"
  | "meeting" | "wrong_number" | "no_conversation" | "other"

export type CallStatus =
  | "imported" | "awaiting_review" | "answer_pasted" | "validating" | "validation_failed"
  | "needs_speaker_check" | "reviewed" | "stale" | "skipped" | "duplicate"

export type Reflection = {
  text: string
  certainty: "confirmed" | "guess" | "unsure"
  at: string
  match: "matched" | "partial" | "contradicted" | "untested" | null
}

/** added: what a list row needs, so opening the list never decrypts reviews. */
export type CallSummary = {
  A: number | null
  B: number | null
  callScore: number | null
  coverage: number | null
  integrity: IntegrityStatus
  openQuestions: number
  mainConcern: string | null
  hasStrategy: boolean
}

export type Call = Stamped & {
  id: string
  learnerId: string | null
  kind: "call" | "meeting"
  direction: "outbound" | "inbound" | "unknown"
  startedAt: string | null
  durationSec: number | null
  source: {
    type: "upload" | "flow" | "paste"
    fileName: string | null
    fileHash: string | null
    sizeBytes: number | null
    mime: string | null
  }
  purpose: CallPurpose | null
  purposeOverride: CallPurpose | null
  status: CallStatus
  latestReviewId: string | null
  starred: boolean
  myReflection: Reflection | null
  keepAudio: boolean
  excludeFromStats: boolean
  tags: string[]
  /** added */
  latestTranscriptId: string | null
  /** added */
  summary: CallSummary | null
}

// ---------------------------------------------------------------- 5.3 Transcript

export type Language = "hinglish" | "hindi" | "english" | "mixed_other"

export type Turn = {
  id: string
  speaker: Speaker
  otherLabel: string | null
  speakerConfidence: Confidence
  startMs: number | null
  endMs: number | null
  text: string
  gloss: string | null
  unclear: boolean
  overlap: boolean
}

export type Transcript = Stamped & {
  id: string
  callId: string
  revision: number
  origin: "gemini_app" | "gemini_api" | "pasted" | "manual_edit"
  language: Language
  speakerConfirmed: boolean
  turns: Turn[]
  unclearCount: number
  coverage: "full" | "partial"
  notes: string[]
  /** added: how much of the recording the turns account for. Measured, not Gemini's claim. */
  heard: HeardReport
  /** added: Gemini's own turn numbers → Relay's, needed to read a later repair from the same chat. */
  gMap: Record<string, string>
}

export type HeardReport = {
  /** End of the last turn. */
  lastSec: number | null
  /** What Gemini said it heard. */
  claimedSec: number | null
  audioSec: number | null
  /** Share of the recording the turns account for: up to the last turn, minus the long gaps below. */
  ratio: number | null
  /** Silences long enough to hide missing speech. afterTurnId is null for one before the first turn. */
  gaps: { afterTurnId: string | null; seconds: number }[]
}

/** added (§7.5): one passage I checked. Void if the words or the speaker change afterwards. */
export type TurnCheck = Stamped & {
  id: string
  callId: string
  turnId: string
  /** Speaker + words at the time of the check. */
  fingerprint: string
  result: "confirmed" | "fixed" | "swapped" | "other_speaker" | "unclear"
  how: "audio" | "without_audio"
}

// ---------------------------------------------------------------- 5.4 Review

export type Evidence = { turnId: string; quote: string; role: EvidenceRole }

export type MyRating = { rating: Rating | null; status: RatingStatus; note: string }

export type CriterionRating = {
  criterionId: string
  status: RatingStatus
  rating: Rating | null
  landed: boolean | null
  reason: string
  evidence: Evidence[]
  responseEvidence: Evidence[]
  betterLine: string | null
  confidence: Confidence
  myOverride: MyRating | null
}

/** Appendix C plus the two extra values in §6.4 ("validation", "other"). */
export const TECHNIQUES = [
  "learner_voiced_plan", "change_talk", "anchor", "price_partition", "small_first_step", "autonomy",
  "specific_reason", "calibrated_question", "implication_question", "tentative_label", "mirroring",
  "reflection", "summary_thats_right", "hesitation_check", "agenda", "acknowledge_ask_reframe",
  "decision_maker_question", "commercial_insight", "humour", "social_proof", "similarity_name_use",
  "validation", "other",
] as const
export type TechniqueId = (typeof TECHNIQUES)[number]

export const RESPONSE_LABELS = [
  "added_detail", "corrected_me", "asked_follow_up", "confirmed", "declined",
  "repeated_question", "changed_subject", "minimal_ack", "laughed", "unclear",
] as const
export type ResponseLabel = (typeof RESPONSE_LABELS)[number]

export type TechniqueMoment = {
  id: string
  technique: TechniqueId
  before: Evidence[]
  move: Evidence[]
  response: Evidence[]
  later: Evidence[]
  responseLabel: ResponseLabel
  landed: boolean | null
  alternativeReading: string | null
  myVerdict: "agree" | "disagree" | null
}

export const HARD_FLAGS = [
  "false_urgency", "fear_shame", "hidden_total", "no_cost_emi", "guarantee",
  "approval_misstated", "fake_anchor", "hidden_commitment",
] as const
export const PENALTY_FLAGS = [
  "barnum_flattery", "lie_claim", "nagging", "no_pressure_plus_pressure", "contradiction",
  "close_over_hesitation", "silence_as_consent", "invented_similarity",
] as const
export const REVIEW_FLAGS = ["learner_suspicion", "shrinking_turns", "abrupt_end", "talking_over"] as const
export const FLAG_CODES = [...HARD_FLAGS, ...PENALTY_FLAGS, ...REVIEW_FLAGS] as const
export type FlagCode = (typeof FLAG_CODES)[number]
export type FlagSeverity = "hard" | "penalty" | "review"

/** §9.4. The first three are "not decided yet". */
export type FlagState =
  | "candidate" | "needs_audio_check" | "needs_source"
  | "confirmed" | "disputed" | "dismissed" | "superseded"

export type IntegrityFlag = {
  id: string
  code: FlagCode
  severity: FlagSeverity
  evidence: Evidence[]
  explanation: string
  verification: "unverified" | "verify_before_repeating" | "contradicts_source" | "supported_by_source"
  sourceRef: string | null
  origin: "gemini" | "detector" | "both"
  myVerdict: "confirmed" | "disputed" | null
  myNote: string | null
  /** added (§9.4) */
  state: FlagState
  /** added (§9.4): "each with a dated reason". */
  history: { state: FlagState; at: string; reason: string }[]
  /** added: what I settled about it. Missing on flags saved before Relay kept this. */
  decision?: FlagDecision | null
}
/** Stands while its lines still say the same (§9.4), so it holds them as they read when I decided. */
export type FlagDecision = { state: FlagState; myVerdict: IntegrityFlag["myVerdict"]; lines: { turnId: string; speaker: Speaker; text: string }[] }

export type DecisiveMoment = { turnId: string; direction: "up" | "down"; summary: string; evidence: Evidence[] }
export type OpennessPoint = { turnId: string; value: -2 | -1 | 0 | 1 | 2; cause: string | null }

export type Coaching = {
  keep: { text: string; evidence: Evidence[] }[]
  fix: { text: string; evidence: Evidence[]; betterLine: string }[]
  practiseLine: string | null
  thirtySecond: { strongest: string; fix: string; openQuestion: string | null }
}

export type LearnerGoal = { statement: string; evidence: Evidence[] }

/**
 * added: Gemini's accepted answer, with Relay's turn IDs, before any check that depends on the transcript.
 * It never changes. Everything shown is worked out from it, so undoing a correction restores the review exactly.
 */
export type ReviewSource = {
  purpose: CallPurpose
  limitations: string[]
  learnerGoal: { statement: string; evidence: RawEvidence[] } | null
  ratings: RawRating[]
  moments: RawMoment[]
  flags: RawFlag[]
  learner: RawSnapshot
  questions: RawQuestion[]
  promises: RawPromise[]
  decisiveMoments: { turnId: string; direction: "up" | "down"; summary: string; evidence: RawEvidence[] }[]
  openness: { turnId: string; value: number; cause: string | null }[]
  coaching: {
    keep: { text: string; evidence: RawEvidence[] }[]
    fix: { text: string; evidence: RawEvidence[]; betterLine: string }[]
    practiseLine: string | null
    thirtySecond: { strongest: string; fix: string; openQuestion: string | null }
  }
  /** Sections that failed the schema. They show as unavailable, never as empty. */
  unavailable: string[]
}
export type RawEvidence = { turnId: string; quote: string }
export type RawRating = {
  criterionId: string; status: RatingStatus; rating: number | null; landed: boolean | null; reason: string
  evidence: RawEvidence[]; responseEvidence: RawEvidence[]; betterLine: string | null; confidence: Confidence
}
export type RawMoment = {
  technique: TechniqueId; before: RawEvidence[]; move: RawEvidence[]; response: RawEvidence[]; later: RawEvidence[]
  responseLabel: ResponseLabel; landed: boolean | null; alternativeReading: string | null
}
export type RawFlag = {
  code: FlagCode; severity: FlagSeverity; evidence: RawEvidence[]; explanation: string
  verification: "unverified" | "verify_before_repeating"
}
export type RawHunch = { statement: string; evidence: RawEvidence[]; confidence: Confidence }
export type RawTalk = { turnId: string; kind: string; strength: number }
export type RawSnapshot = {
  primaryMotive: RawHunch | null
  hiddenFear: RawHunch | null
  decisionMakers: { who: string; evidence: RawEvidence[] }[]
  constraints: { statement: string; evidence: RawEvidence[] }[]
  awarenessStage: "exploring" | "comparing" | "ready" | "unknown"
  buyingSignals: RawEvidence[]
  redFlags: RawEvidence[]
  style: string | null
  changeTalk: RawTalk[]
  sustainTalk: RawTalk[]
}
export type RawQuestion = {
  question: RawEvidence; topic: string; repeats: RawEvidence[]; answerEvidence: RawEvidence[]
  status: QuestionStatus; learnerConfirmed: boolean | null
}
export type RawPromise = {
  owner: "counsellor" | "learner" | "other"; action: string; dueWords: string | null
  agreement: "proposed" | "agreed" | "declined" | "unclear"; evidence: RawEvidence[]
}

export type Review = Stamped & {
  id: string
  callId: string
  transcriptId: string
  transcriptRevision: number
  versions: {
    rubric: string
    reviewerPrompt: string
    strategistPrompt: string | null
    schema: string
    detectors: string
  }
  route: Route
  model: string | null
  packetId: string
  status: "draft" | "accepted" | "partially_accepted" | "superseded" | "rejected"
  purpose: CallPurpose
  limitations: string[]
  ratings: CriterionRating[]
  moments: TechniqueMoment[]
  flags: IntegrityFlag[]
  learnerSnapshot: LearnerSnapshot
  questions: QuestionObservation[]
  promises: PromiseObservation[]
  decisiveMoments: DecisiveMoment[]
  openness: OpennessPoint[]
  coaching: Coaching
  /** The spec embeds the plan here; it lives once, in the `plans` store, and this points to it. */
  strategistPlanId: string | null
  computed: ComputedScores
  validation: ValidationReport
  detectorCandidates: DetectorCandidate[]
  /** A correction changed something it rested on, so Gemini should judge it again. A small fix to the wording doesn't (§5.3). */
  stale: boolean
  /** added: the corrected lines it no longer counts on. */
  outdated: string[]
  /** added: my verdicts by moment, including moments a correction has hidden for now. */
  momentVerdicts: Record<string, "agree" | "disagree">
  /** added: §6.4 has it, §5.4 doesn't. */
  learnerGoal: LearnerGoal | null
  /** added */
  metrics: CallMetrics
  /** added */
  source: ReviewSource
  /** added: fingerprint of each cited turn as Gemini judged it, to find the revision it was judged on. */
  judged: Record<string, string>
  /** added: format problems found when the answer was read, kept so the report survives a re-check. */
  formatReport: { fixes: ReportLine[]; rejections: ReportLine[] }
}

// ---------------------------------------------------------------- 5.5 Questions and promises

export type QuestionStatus = "answered" | "partly_answered" | "open" | "deferred" | "withdrawn" | "unknown"

export type QuestionObservation = {
  question: Evidence
  topic: string
  repeats: Evidence[]
  answerEvidence: Evidence[]
  status: QuestionStatus
  learnerConfirmed: boolean | null
}

export type PromiseOwner = "counsellor" | "learner" | "other"

export type PromiseObservation = {
  owner: PromiseOwner
  action: string
  dueWords: string | null
  dueAt: string | null
  agreement: "proposed" | "agreed" | "declined" | "unclear"
  evidence: Evidence[]
}

export type Question = Stamped & {
  id: string
  learnerId: string
  topic: string
  firstAsked: TurnRef
  mentions: TurnRef[]
  status: QuestionStatus
  resolvedIn: TurnRef | null
  myOverride: QuestionStatus | null
  /** added: the learner's own words, for the brief. */
  quote: string
  /** added: I said this is the same question as another one (§10.2, "ask me"). */
  mergedInto: string | null
}

export type PromiseState = "proposed" | "agreed" | "done" | "cancelled" | "overdue" | "unknown"

export type PromiseRecord = Stamped & {
  id: string
  learnerId: string
  owner: PromiseOwner
  action: string
  dueWords: string | null
  dueAt: string | null
  /** Never stored as "overdue": that depends on the clock and is worked out when shown (§5.15). */
  state: Exclude<PromiseState, "overdue">
  source: TurnRef
  completion: { at: string; how: "me" | "later_call_evidence" | "flow"; evidence: TurnRef | null } | null
  /** added: my own change of state wins over anything a later call implies. */
  myState: "done" | "cancelled" | "agreed" | null
  quote: string
  /** added: "request" when the other side asked and nobody clearly agreed. */
  basis: "promise" | "request"
}

// ---------------------------------------------------------------- 5.7 Meetings

export type Meeting = Stamped & {
  id: string
  learnerId: string
  scheduledAt: string | null
  startedAt: string | null
  endedAt: string | null
  state: "planned" | "attended" | "rescheduled" | "cancelled" | "no_show" | "unknown"
  attendees: ("learner" | "parent" | "spouse" | "other_counsellor" | "other")[]
  source: "notes" | "transcript"
  callId: string | null
  notes: string
  agreedNext: string | null
}

// ---------------------------------------------------------------- 5.8 Hypotheses

export type HypothesisKind = "motive" | "fear" | "decision_maker" | "constraint" | "objection_next" | "awareness_stage"
export const HYPOTHESIS_KINDS: readonly HypothesisKind[] = [
  "motive", "fear", "decision_maker", "constraint", "objection_next", "awareness_stage",
]

/** Kinds that name a worry, so "X isn't the problem" can contradict them. Wanting something isn't undone that way. */
export const WORRY_KINDS: readonly HypothesisKind[] = ["fear", "constraint", "objection_next"]

export type HypothesisStatus = "candidate" | "supported" | "confirmed" | "contradicted" | "retired"

export type HypothesisEvidence = { callId: string; turnId: string; quote: string; direction: "supports" | "contradicts" }

export type LearnerHypothesis = Stamped & {
  id: string
  learnerId: string
  kind: HypothesisKind
  statement: string
  confidence: number
  status: HypothesisStatus
  evidence: HypothesisEvidence[]
  firstSeen: string
  lastUpdated: string
  confirmedBy: "learner_words" | "me" | null
  /** added: my action wins over the update rule (§10.3). */
  mine: { status: "confirmed" | "retired" | null; statement: string | null } | null
}

// ---------------------------------------------------------------- 5.9 Snapshot

export type Hunch = { statement: string; evidence: Evidence[]; confidence: Confidence }
export const CHANGE_TALK_KINDS = ["desire", "ability", "reason", "need", "commitment", "activation", "taking_steps"] as const
export type ChangeTalkKind = (typeof CHANGE_TALK_KINDS)[number]

export type LearnerSnapshot = {
  primaryMotive: Hunch | null
  hiddenFear: Hunch | null
  decisionMakers: { who: string; evidence: Evidence[] }[]
  constraints: { statement: string; evidence: Evidence[] }[]
  awarenessStage: "exploring" | "comparing" | "ready" | "unknown"
  buyingSignals: Evidence[]
  redFlags: Evidence[]
  style: string | null
  changeTalk: { turnId: string; kind: ChangeTalkKind; strength: 1 | 2 | 3 }[]
  sustainTalk: { turnId: string; kind: string; strength: 1 | 2 | 3 }[]
}

// ---------------------------------------------------------------- 5.10 Strategist

export type PlanHypothesis = {
  kind: HypothesisKind
  statement: string
  confidence: number
  evidence: Evidence[]
  /** added: the prompt asks for these three; the spec's schema had nowhere to put them. */
  contrary: Evidence[]
  alternative: string | null
  tellApart: string | null
}

export type StrategistPlan = Stamped & {
  id: string
  callId: string
  learnerId: string | null
  promptVersion: string
  read: {
    hypotheses: PlanHypothesis[]
    realDecision: string
    whoDecides: string | null
    likelyNextObjection: string | null
  }
  leverage: { caresMost: string; costOfWaitingInTheirWords: Evidence[]; whatMakesYesEasy: string }
  frameMoments: { turnId: string; held: boolean; summary: string }[]
  stall: {
    lastTwoWay: Evidence | null
    lastClearRequest: Evidence | null
    owed: string[]
    firstUnanswered: Evidence | null
    alternativeExplanation: string
    noMiss: boolean
  }
  /** Lines are null when the learner's contact state blocks outreach (§6.3.3). */
  nextCall: {
    opener: string | null
    firstQuestion: string | null
    objectionPlan: string | null
    anchor: string | null
    close: string | null
    avoid: string[]
  }
  sayDifferently: { turnId: string; mine: string; better: string; why: string }[]
  honestLever: boolean
  recommendation: "push_forward" | "nurture" | "defer" | "disqualify"
  /** added */
  packetId: string
  transcriptRevision: number
  validation: ValidationReport
  /** added: fingerprint of each line it quotes, as it was then. What still stands after a fix is in domain/strategy.ts. */
  judged: Record<string, string>
  model: string | null
}

// ---------------------------------------------------------------- 5.11 Corrections and lessons

export type CorrectionReason =
  | "wrong_speaker" | "mistranscribed" | "misread_intent" | "not_applicable" | "too_harsh" | "too_lenient"
  | "flag_wrong_deadline_was_real" | "flag_wrong_other" | "other"

export type CorrectionTargetKind =
  | "speaker" | "turn_text" | "rating" | "flag" | "moment" | "question_status" | "promise" | "hypothesis" | "purpose"

export type Correction = Stamped & {
  id: string
  callId: string
  reviewId: string | null
  target: { kind: CorrectionTargetKind; id: string }
  before: unknown
  after: unknown
  reasonCode: CorrectionReason
  note: string
}

export type LessonScope = { criterionId?: string; flagCode?: FlagCode; technique?: TechniqueId; topic?: string; purpose?: CallPurpose }

export type Lesson = Stamped & {
  id: string
  text: string
  scope: LessonScope
  fromCorrectionIds: string[]
  timesApplied: number
  active: boolean
  /** added: a draft waits for my click before it can reach a packet (§11.2). */
  approved: boolean
}

// ---------------------------------------------------------------- 5.12 Outcomes

export type OutcomeEvent = Stamped & {
  id: string
  learnerId: string
  stage: LeadStage
  at: string
  source: "me" | "flow"
  reason: string | null
  reasonSource: "learner_said" | "my_guess" | null
}

// ---------------------------------------------------------------- 5.13 Later phases

export type PlaybookItem = Stamped & {
  id: string
  kind: "opening" | "discovery_question" | "objection_response" | "anchor" | "close" | "reframe" | "label"
  situation: string
  line: string
  source: { callId: string; turnIds: string[] }
  evidenceOfEffect: Evidence[]
  counterExamples: { callId: string; turnIds: string[] }[]
  outcomeOfSourceLearner: LeadStage
  pinned: boolean
  retired: boolean
}

export type PracticeAttempt = Stamped & {
  id: string
  drill: "replay" | "jane" | "steer" | "close"
  sourceCallId: string
  promptTurnId: string
  myAnswer: string
  feedback: string
  score: number | null
  at: string
}

export type Experiment = Stamped & {
  id: string
  skill: string
  criterionId: string | null
  startsOn: string
  endsOn: string
  opportunities: number
  attempts: number
  examples: TurnRef[]
  result: string | null
}

export type RecalibrationProposal = Stamped & {
  id: string
  windowDays: number
  changes: {
    criterionId: string; from: number; to: number; effect: number
    nConverted: number; nLost: number; examples: string[]
  }[]
  state: "proposed" | "accepted" | "edited" | "rejected"
  resultingRubricVersion: string | null
}

/** §9.8. The store exists from Phase 1 so adding the screen later needs no migration. */
export type ReferenceDoc = Stamped & {
  id: string
  university: string
  programme: string
  intake: string
  name: string
  issuedOn: string
  validUntil: string | null
  facts: { totalFee: number | null; semesterFee: number | null; examMode: string | null; approval: string | null }
}

// ---------------------------------------------------------------- 5.14 Batches, jobs, packets

export type Batch = Stamped & {
  id: string
  route: Route
  jobIds: string[]
  state: "open" | "paused" | "done"
  estCostInr: number | null
}

export type JobState =
  | "queued" | "packet_ready" | "waiting_for_answer" | "answer_received" | "validating"
  | "done" | "failed" | "skipped" | "paused"

export type Job = Stamped & {
  id: string
  batchId: string
  callId: string
  state: JobState
  /** added: so "resume" returns to exactly where I paused. */
  pausedFrom: JobState | null
  attempts: number
  lastError: string | null
  packetId: string | null
  /** Pasted answer parts for the packet above. Dropped 7 days after they are used (§6.7). */
  parts: string[]
  partsDropAt: string | null
}

export type ExchangeStage = "transcribe" | "review" | "review_text" | "strategy"

export type Packet = Stamped & {
  id: string
  callId: string
  jobId: string
  stage: ExchangeStage
  attempt: number
  route: Route
  /** Transcript revision the text was built from; 0 when Gemini makes the transcript itself. */
  sourceRevision: number
  promptVersion: string
  rubricVersion: string
  /** Version of the answer format this message asked for (§3.3 calls it schemaVersion, which every record already has). */
  answerFormat: string
  /** Kept 7 days, then dropped. The hash stays. */
  text: string | null
  textHash: string
  textDropsAt: string
  memorySnapshotIds: string[]
  /** For text packets: the g numbers shown to Gemini → Relay's turn IDs. */
  gMap: Record<string, string> | null
  /** What redaction hid, per turn. Never leaves this vault. */
  tokens: RedactionToken[]
  copiedAt: string | null
  /** Set when its answer was accepted. After that, only a repair may use it. */
  usedAt: string | null
  repairsUsed: number
}

export type RedactionToken = { token: string; original: string; turnId: string | null }

// ---------------------------------------------------------------- Stores the spec names without a type

export type FindingKind = "rating" | "moment" | "flag" | "question" | "promise"

/** One observation per row, so later phases can compare calls without opening every review. */
export type Finding = Stamped & {
  id: string
  callId: string
  reviewId: string
  learnerId: string | null
  kind: FindingKind
  /** Criterion ID, technique, flag code or topic. */
  ref: string
  value: number | string | null
  landed: boolean | null
  turnIds: string[]
}

export type Waveform = Stamped & { id: string; callId: string; points: number[]; durationSec: number }

/** Written once per recording I choose to keep; the sound itself is in separate pieces. */
export type AudioManifest = Stamped & {
  id: string
  callId: string
  mime: string
  sizeBytes: number
  chunks: number
}

/** What left Relay, when and for which call. Never any content (§4.5). */
export type AuditEvent = Stamped & {
  id: string
  at: string
  what: "packet_copied" | "repair_copied" | "continuation_copied" | "backup_exported"
  callId: string | null
  packetId: string | null
  route: Route | null
}

export type ConsentTick = { key: string; text: string; at: string }

export type Settings = Stamped & {
  id: "app"
  autoLockMinutes: number
  repairRounds: 1 | 2
  trustConfidentSpeakers: boolean
  showCallScore: boolean
  defaultMode: "review" | "transcribe_first"
  memoryBudgetWords: number
  activeRubric: string
  consent: ConsentTick[]
  /** What I call the browser profile this vault lives in. A page can't read that itself. */
  browserProfile: string
  origin: string
  lastBackupAt: string | null
  /** Added. The Gemini model I last said I used, so I don't have to type it for every call (§3.3). */
  geminiModel: string
  /** Added. Which version of the rules the saved reviews were worked out with. */
  reviewRules: number
}

export type RubricVersion = Stamped & {
  id: string
  rubric: Rubric
  source: "shipped" | "edited" | "recalibrated"
}

export type PromptVersion = Stamped & { id: string; step: string; text: string; hash: string }

// ---------------------------------------------------------------- Rubric (Appendix A)

export type Axis = "A" | "B"
export type Family = "counselling" | "read" | "steer" | "commit"

export type Criterion = {
  id: string
  axis: Axis
  family: Family
  weight: number
  name: string
  definition: string
  appliesTo: CallPurpose[]
  anchors: Record<"0" | "1" | "2" | "3" | "4", string>
  strong: string
  weak: string
  evidenceGrade: string
  improve: string
}

export type Rubric = {
  version: string
  createdAt: string
  axisWeights: { A: number; B: number }
  coverage: { minRated: number; minCoverage: number; subscoreMinRated: number; subscoreMinCoverage: number }
  bands: { green: number; amber: number }
  landedCap: number
  integrity: {
    hardFlagCap: number
    maxPenaltyPerCall: number
    flags: Record<FlagCode, { severity: FlagSeverity; penaltyPoints?: number; label: string }>
  }
  criteria: Criterion[]
}

// ---------------------------------------------------------------- Scores (Part 9)

export type AxisScore = {
  /** null means "not enough evidence", never zero. */
  score: number | null
  coverage: number | null
  rated: number
  applicable: number
}

export type IntegrityStatus = "clean" | "penalties" | "flagged" | "pending" | "review"

export type PenaltyLine = {
  flagId: string
  code: FlagCode
  label: string
  /** Points actually taken off. 0 when the line explains why nothing was deducted. */
  points: number
  turnIds: string[]
  why: string | null
}

export type SkillBar = "discovery" | "value" | "objection" | "next_steps"

export type ComputedScores = {
  rubricVersion: string
  A: AxisScore
  B: AxisScore
  /** Axis B after penalties. */
  adjustedB: number | null
  read: AxisScore
  steer: AxisScore
  commit: AxisScore
  skills: Record<SkillBar, number | null>
  penalties: PenaltyLine[]
  integrity: IntegrityStatus
  pendingHardFlags: number
  /** Before the cap and before rounding. */
  blend: number | null
  callScore: number | null
  capped: boolean
  /** Plain sentences for whatever is missing. */
  notes: string[]
}

// ---------------------------------------------------------------- Validation (Part 7)

export type ReportLine = { kind: string; detail: string; path: string }

export type ValidationReport = {
  accepted: boolean
  partial: boolean
  fixes: ReportLine[]
  rejections: ReportLine[]
  repairMessage: string | null
}

// ---------------------------------------------------------------- Detectors and metrics (Part 8)

export type DetectorCandidate = {
  detector: string
  turnId: string
  /** Character offsets into the turn's text. */
  span: [number, number]
  matchedText: string
  note: string
  /** Set when the candidate could be an integrity flag. */
  flag: FlagCode | null
}

export type ThirdShare = { share: number | null; change: number; sustain: number; excluded: number }

export type CallMetrics = {
  /** Always true: Gemini's times are whole seconds. */
  approximate: true
  /** Why the timed numbers are missing, or null when they are present. */
  timedUnavailable: string | null
  talkShare: number | null
  overlapSec: number | null
  longestCounsellorSec: number | null
  longestLearnerSec: number | null
  counsellorQuestions: number
  openQuestionShare: number | null
  reflectionToQuestion: number | null
  medianGapSec: number | null
  /** null when the times are too coarse to show a 0.3 s gap. */
  quickReplies: number | null
  interruptions: number | null
  changeTalk: { by: "time" | "turn_order"; thirds: [ThirdShare, ThirdShare, ThirdShare]; whole: ThirdShare }
  /** Strongest learner commitment or activation in the last fifth. */
  endCommitment: 0 | 1 | 2 | 3
  prematurePitches: number
  openQuestionsBeforeFee: number | null
  minutesToFirstFee: number | null
  /** Counsellor turns that use the learner's name; null when no name is recorded. */
  nameUses: number | null
}
