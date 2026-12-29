/**
 * A small iCalendar (RFC 5545) reader for the invitation attached to an email: the
 * calendar's METHOD and its first VEVENT. Only the fields Clearbox shows are read.
 */

export interface IcsPerson {
  name?: string;
  email: string;
  /** PARTSTAT, upper case: NEEDS-ACTION, ACCEPTED, TENTATIVE, DECLINED. */
  partstat?: string;
}

export interface IcsEvent {
  /** REQUEST, CANCEL, REPLY, PUBLISH (upper case); REQUEST when absent. */
  method: string;
  uid: string;
  sequence: number;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  location?: string;
  joinUrl?: string;
  cancelled: boolean;
  organizer?: IcsPerson;
  attendees: IcsPerson[];
}

interface Property {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** Joins folded lines (a line starting with a space or tab continues the one before). */
function unfold(text: string): string[] {
  return text.replace(/\r\n|\r/g, "\n").replace(/\n[ \t]/g, "").split("\n");
}

function parseLine(line: string): Property | null {
  // The value starts at the first colon outside a quoted parameter.
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    else if (line[i] === ":" && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon < 1) return null;
  const [name, ...rawParams] = line.slice(0, colon).split(";");
  const params: Record<string, string> = {};
  for (const p of rawParams) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: name!.toUpperCase(), params, value: line.slice(colon + 1) };
}

const unescapeText = (v: string) => v.replace(/\\[nN]/g, "\n").replace(/\\([,;\\])/g, "$1");

function person(p: Property): IcsPerson | null {
  const email = p.value.replace(/^mailto:/i, "").trim().toLowerCase();
  if (!email.includes("@")) return null;
  return { email, ...(p.params.CN ? { name: unescapeText(p.params.CN) } : {}), ...(p.params.PARTSTAT ? { partstat: p.params.PARTSTAT.toUpperCase() } : {}) };
}

/** Minutes east of UTC that `zone` is at `utcMs`, or null when the runtime doesn't know the zone. */
function zoneOffsetMinutes(zone: string, utcMs: number): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(new Date(utcMs));
    const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
    return Math.round((asUtc - utcMs) / 60_000);
  } catch {
    return null;
  }
}

/** "+0530" or "-0800" to minutes. */
const offsetMinutes = (v: string) => {
  const m = /^([+-])(\d{2})(\d{2})/.exec(v.trim());
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
};

/**
 * A DTSTART or DTEND value as an instant. Dates (all-day) are midnight UTC of that date. A
 * TZID the runtime doesn't know (Outlook sends Windows names) uses the standard offset of
 * the calendar's own VTIMEZONE, which can be an hour off during daylight saving.
 */
function toDate(p: Property, zones: Map<string, number>): { date: Date; allDay: boolean } | null {
  const v = p.value.trim();
  const d = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(v);
  if (!d) return null;
  const [, y, mo, da, h, mi, s, z] = d;
  const wall = Date.UTC(Number(y), Number(mo) - 1, Number(da), Number(h ?? 0), Number(mi ?? 0), Number(s ?? 0));
  if (h === undefined || p.params.VALUE === "DATE") return { date: new Date(wall), allDay: true };
  if (z) return { date: new Date(wall), allDay: false };
  const zone = p.params.TZID;
  if (!zone) return { date: new Date(wall), allDay: false };
  // Two passes settle the offset across a daylight-saving change.
  const first = zoneOffsetMinutes(zone, wall);
  if (first !== null) {
    const guess = wall - first * 60_000;
    const second = zoneOffsetMinutes(zone, guess) ?? first;
    return { date: new Date(wall - second * 60_000), allDay: false };
  }
  return { date: new Date(wall - (zones.get(zone) ?? 0) * 60_000), allDay: false };
}

const JOIN_LINK = /https:\/\/[^\s"<>]*(?:meet\.google\.com|zoom\.us|teams\.microsoft\.com|teams\.live\.com|webex\.com)[^\s"<>]*/i;

/** The calendar's method and first event, or null when there is no usable VEVENT. */
export function parseIcs(text: string): IcsEvent | null {
  let method = "REQUEST";
  const zones = new Map<string, number>();
  let zoneId: string | undefined;
  let inStandard = false;
  let event: Property[] | null = null;
  let depth = 0;

  for (const line of unfold(text)) {
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === "BEGIN") {
      const what = p.value.toUpperCase();
      if (what === "VEVENT" && event === null) {
        event = [];
        depth = 1;
      } else if (event && depth > 0) depth++;
      if (what === "STANDARD") inStandard = true;
      continue;
    }
    if (p.name === "END") {
      const what = p.value.toUpperCase();
      if (event && depth > 0) depth--;
      if (what === "STANDARD") inStandard = false;
      if (what === "VTIMEZONE") zoneId = undefined;
      continue;
    }
    if (event && depth === 1) event.push(p);
    else if (event === null || depth === 0) {
      if (p.name === "METHOD") method = p.value.trim().toUpperCase();
      if (p.name === "TZID") zoneId = p.value.trim();
      if (p.name === "TZOFFSETTO" && inStandard && zoneId) zones.set(zoneId, offsetMinutes(p.value));
    }
  }
  if (!event) return null;

  const one = (name: string) => event!.find((p) => p.name === name);
  const uid = one("UID")?.value.trim();
  const startProp = one("DTSTART");
  const start = startProp && toDate(startProp, zones);
  if (!uid || !start) return null;
  const endProp = one("DTEND");
  let end = endProp ? toDate(endProp, zones)?.date : undefined;
  if (!end || end.getTime() <= start.date.getTime()) {
    // No end: a day for a date, otherwise an instant (RFC 5545 §3.6.1). A DURATION is not read.
    end = new Date(start.date.getTime() + (start.allDay ? 86_400_000 : 0));
  }
  const location = one("LOCATION") ? unescapeText(one("LOCATION")!.value).trim() : "";
  const description = one("DESCRIPTION") ? unescapeText(one("DESCRIPTION")!.value) : "";
  const joinUrl =
    one("X-GOOGLE-CONFERENCE")?.value.trim() ||
    (one("URL")?.value.trim().match(/^https:\/\//) ? one("URL")!.value.trim() : undefined) ||
    JOIN_LINK.exec(location)?.[0] ||
    JOIN_LINK.exec(description)?.[0];

  return {
    method,
    uid,
    sequence: Number(one("SEQUENCE")?.value) || 0,
    title: one("SUMMARY") ? unescapeText(one("SUMMARY")!.value).trim() || "(no title)" : "(no title)",
    start: start.date,
    end,
    allDay: start.allDay,
    ...(location ? { location } : {}),
    ...(joinUrl ? { joinUrl } : {}),
    cancelled: method === "CANCEL" || one("STATUS")?.value.trim().toUpperCase() === "CANCELLED",
    ...(one("ORGANIZER") && person(one("ORGANIZER")!) ? { organizer: person(one("ORGANIZER")!)! } : {}),
    attendees: event.filter((p) => p.name === "ATTENDEE").flatMap((p) => person(p) ?? []),
  };
}
