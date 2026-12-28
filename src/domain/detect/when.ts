/** Dates and times in Hinglish: finding them, and working out a promise's due time (§10.4). */
import { firstHit, pattern, type Hit } from "./match"
import { DAY_MS, fromIst, istParts, toIstIso } from "../time"

const HOURS: Record<string, number> = {
  ek: 1, do: 2, teen: 3, chaar: 4, char: 4, paanch: 5, panch: 5, chhe: 6, chhah: 6, chah: 6, che: 6, saat: 7, aath: 8, ath: 8, nau: 9, das: 10, gyarah: 11, gyara: 11, barah: 12, bara: 12,
  एक: 1, दो: 2, तीन: 3, चार: 4, पांच: 5, पाँच: 5, छह: 6, छे: 6, सात: 7, आठ: 8, नौ: 9, दस: 10, ग्यारह: 11, बारह: 12,
}
/** Sunday is 0, as in istParts(). */
const WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0, ravivaar: 0, ravivar: 0, itvaar: 0, itwar: 0, monday: 1, mon: 1, somvaar: 1, somvar: 1, tuesday: 2, tue: 2, mangalvaar: 2, mangalvar: 2, mangal: 2,
  wednesday: 3, wed: 3, budhvaar: 3, budhvar: 3, budh: 3, thursday: 4, thu: 4, guruvaar: 4, guruvar: 4, friday: 5, fri: 5, shukravaar: 5, shukravar: 5, shukrvar: 5,
  saturday: 6, sat: 6, shanivaar: 6, shanivar: 6, रविवार: 0, सोमवार: 1, मंगलवार: 2, बुधवार: 3, गुरुवार: 4, शुक्रवार: 5, शनिवार: 6,
}
const MONTHS: Record<string, number> = {
  jan: 1, january: 1, janwari: 1, janvari: 1, feb: 2, february: 2, farwari: 2, farvari: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, mai: 5, jun: 6, june: 6, jul: 7, july: 7, julai: 7,
  aug: 8, august: 8, agast: 8, sep: 9, sept: 9, september: 9, sitambar: 9, oct: 10, october: 10, aktubar: 10, nov: 11, november: 11, navambar: 11, dec: 12, december: 12, disambar: 12,
  जनवरी: 1, फरवरी: 2, मार्च: 3, अप्रैल: 4, मई: 5, जून: 6, जुलाई: 7, अगस्त: 8, सितंबर: 9, अक्टूबर: 10, नवंबर: 11, दिसंबर: 12,
}
const alt = (o: Record<string, unknown>) => Object.keys(o).sort((a, b) => b.length - a.length).join("|")

const TODAY = "aaj|aj|today|tonight|आज"
const TOMORROW = "tomorrow"
const KAL = "kal|कल"
const PARSO = "parso|parson|परसों"
const PART = "subah|savere|morning|dopahar|dopeher|afternoon|shaam|sham|evening|raat|night|सुबह|दोपहर|शाम|रात"
const CLOCK = `(?:(\\d{1,2})(?:[:.](\\d{2}))?|(${alt(HOURS)}))\\s*(?:baje|bje|बजे|o'?clock)|(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm)`
const VAGUE = "salary\\s+ke\\s+baad|next\\s+week|agle?\\s+hafte|agla\\s+hafta|agle\\s+mahine|next\\s+month|month\\s+end|mahine\\s+ke\\s+end|diwali\\s+ke\\s+baad|holi\\s+ke\\s+baad|weekend|kuch\\s+din|thodi\\s+der|jaldi|baad\\s+mein|अगले\\s+हफ्ते"

export const TIME_WORDS = pattern(`${CLOCK}|${TODAY}|${TOMORROW}|${KAL}|${PARSO}|${PART}|${alt(WEEKDAYS)}|${VAGUE}`)

const CALENDAR = pattern([
  `(\\d{1,2})(?:st|nd|rd|th)?\\s+(${alt(MONTHS)})(?:\\s*,?\\s*(\\d{4})(?!-\\d))?`,
  `(${alt(MONTHS)})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\s*(?:%|lakh|hazaar|k|baje))(?:\\s*,?\\s*(\\d{4})(?!-\\d))?`,
  "(\\d{4})-(\\d{2})-(\\d{2})",
  "(\\d{1,2})[/.](\\d{1,2})[/.](\\d{2,4})",
  "(\\d{1,2})\\s*(?:tareekh|tarikh|तारीख)",
].join("|"))

export type CalendarDate = Hit & { day: number; month: number | null; year: number | null }

const year = (text: string | undefined) => (text ? (text.length === 2 ? 2000 + Number(text) : Number(text)) : null)

/** Dates on the calendar ("15 Jan"), as opposed to "kal" or "Monday". */
export function findDates(text: string): CalendarDate[] {
  return [...text.matchAll(CALENDAR)].flatMap((m) => {
    const base = { start: m.index, end: m.index + m[0].length, text: m[0] }
    const month = (name: string | undefined) => (name ? (MONTHS[name.toLowerCase()] ?? null) : null)
    let date: CalendarDate
    if (m[1]) date = { ...base, day: Number(m[1]), month: month(m[2]), year: year(m[3]) }
    else if (m[4]) date = { ...base, day: Number(m[5]), month: month(m[4]), year: year(m[6]) }
    else if (m[7]) date = { ...base, day: Number(m[9]), month: Number(m[8]), year: Number(m[7]) }
    else if (m[10]) date = { ...base, day: Number(m[10]), month: Number(m[11]), year: year(m[12]) }
    else date = { ...base, day: Number(m[13]), month: null, year: null }
    return date.day >= 1 && date.day <= 31 && (date.month === null || (date.month >= 1 && date.month <= 12)) ? [date] : []
  })
}

/** "15 Jan" matches "15 January 2027"; a missing month or year doesn't count against it. */
export const sameDate = (a: CalendarDate, b: CalendarDate) =>
  a.day === b.day && (a.month === null || b.month === null || a.month === b.month) && (a.year === null || b.year === null || a.year === b.year)

const PAST = pattern("tha|thi|the|bheja|bheji|bhej\\s+di?ya|kiya|kari|hua|hui|gaya|gayi|bola|bataya|mila|था|थी|थे|भेजा|किया|हुआ|गया")
const FUTURE = pattern("\\p{L}*(?:unga|ungi|oonga|oongi|enge|ega|egi|oge|ogi)|(?:det|kart|bhejt|bhart|aat|batat|let)[aei]\\s+(?:hoon|hun|hu|hain)|dijiy[ea]g?a?|will|'ll|\\p{L}*(?:ूंगा|ूँगा|ूंगी|ेंगे|ेगा|ेगी|ोगे)")

/**
 * The due time, or null when the words don't pin one down. A guess here would show up as a broken promise, so
 * anything unclear stays as words (§10.4). `sentence` is the whole line: Hindi uses "kal" for both yesterday and
 * tomorrow, and only the verb tells them apart.
 */
export function resolveDue(dueWords: string | null, sentence: string, callStartedAt: string | null, now?: string): string | null {
  const base = callStartedAt ?? now ?? null
  if (!dueWords || !base) return null
  const words = dueWords.toLowerCase()
  const start = istParts(Date.parse(base))
  if (firstHit(pattern(VAGUE), words) && !firstHit(pattern(CLOCK), words)) return null

  let offset: number | null = null
  const date = findDates(words)[0]
  const weekday = firstHit(pattern(alt(WEEKDAYS)), words)
  if (date) {
    const month = date.month ?? (date.day >= start.day ? start.month : start.month + 1)
    const target = fromIst(date.year ?? start.year, month, date.day)
    const startDay = fromIst(start.year, start.month, start.day)
    // "5 Jan", said in December, is next year's.
    const resolved = target < startDay && date.year === null ? fromIst(start.year + 1, month, date.day) : target
    offset = Math.round((resolved - startDay) / DAY_MS)
  } else if (firstHit(pattern(TODAY), words)) offset = 0
  else if (firstHit(pattern(TOMORROW), words)) offset = 1
  else if (firstHit(pattern(KAL), words) || firstHit(pattern(PARSO), words)) {
    const parso = firstHit(pattern(PARSO), words) !== null
    const ahead = isAhead(sentence, pattern(parso ? PARSO : KAL))
    if (ahead === null) return null
    offset = (parso ? 2 : 1) * (ahead ? 1 : -1)
  } else if (weekday) {
    const target = WEEKDAYS[weekday.text.toLowerCase()]
    if (target === undefined) return null
    offset = (target - start.weekday + 7) % 7 || 7
  }

  const clock = pattern(CLOCK, "iu").exec(words)
  const part = firstHit(pattern(PART), words)?.text ?? (words.includes("tonight") ? "raat" : null)
  // "Shaam tak bhej dunga" with no day means today, as long as that part of today is still ahead.
  const partEnd = part === null ? null : endOf(part)
  if (offset === null) {
    if (!clock && (partEnd === null || partEnd[0] <= start.hour)) return null
    offset = 0
  }
  // A day with no time of day is due by the end of that day.
  let hour = 23
  let minute = 59
  if (clock) {
    const spoken = clock[1] ?? clock[4]
    hour = spoken ? Number(spoken) : (HOURS[clock[3]?.toLowerCase() ?? ""] ?? NaN)
    minute = Number(clock[2] ?? clock[5] ?? 0)
    if (!Number.isFinite(hour) || hour > 23 || minute > 59) return null
    hour = to24h(hour, part, clock[6]?.toLowerCase() ?? null, offset === 0 ? start.hour : null)
  } else if (partEnd) {
    ;[hour, minute] = partEnd
  }
  return toIstIso(fromIst(start.year, start.month, start.day + offset, hour, minute))
}

/** Tomorrow or yesterday? The verb in the same clause decides: "main kal bhejunga, kuch miss kiya?" is tomorrow. */
function isAhead(sentence: string, day: RegExp): boolean | null {
  const read = (text: string) => {
    const [future, past] = [firstHit(FUTURE, text) !== null, firstHit(PAST, text) !== null]
    return future === past ? null : future
  }
  const clause = sentence.split(/[,.;!?।]+/).find((part) => firstHit(day, part))
  return (clause ? read(clause) : null) ?? read(sentence)
}

/** "kal shaam tak" with no hour: the end of that part of the day. */
function endOf(part: string): [number, number] {
  if (/subah|savere|morning|सुबह/iu.test(part)) return [12, 0]
  if (/dopahar|dopeher|afternoon|दोपहर/iu.test(part)) return [16, 0]
  if (/shaam|sham|evening|शाम/iu.test(part)) return [20, 0]
  return [23, 59]
}

/** "6 baje" with no "shaam": the next 6 o'clock in waking hours (8 am to 8 pm). */
function to24h(hour: number, part: string | null, meridiem: string | null, afterHour: number | null): number {
  if (meridiem) return (hour % 12) + (meridiem === "pm" ? 12 : 0)
  if (hour > 12 || hour === 0) return hour
  if (part) {
    if (/subah|savere|morning|सुबह/iu.test(part)) return hour % 12
    if (/raat|night|रात/iu.test(part)) return hour === 12 ? 24 : hour >= 7 ? hour + 12 : hour
    return hour === 12 ? 12 : hour + 12
  }
  if (hour === 12) return 12
  const morning = hour >= 8
  if (afterHour !== null && morning && hour <= afterHour) return hour + 12
  return morning ? hour : hour + 12
}
