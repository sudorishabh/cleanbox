import { describe, expect, it } from "vitest";
import { parseIcs } from "../src/ics";

const crlf = (lines: string[]) => lines.join("\r\n");

const GOOGLE_INVITE = crlf([
  "BEGIN:VCALENDAR",
  "PRODID:-//Google Inc//Google Calendar 70.9054//EN",
  "METHOD:REQUEST",
  "BEGIN:VEVENT",
  "DTSTART:20261230T100000Z",
  "DTEND:20261230T103000Z",
  "UID:abc123@google.com",
  "ORGANIZER;CN=Priya Shah:mailto:priya.shah@acme.com",
  "ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;CN=Priya Shah:mailto:priya.shah@acme.com",
  "ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;CN=alex@example.com;X-NUM-GUESTS=0:mailto:Alex@Example.com",
  "X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij",
  "SEQUENCE:0",
  "SUMMARY:Q3 review\\, final numbers",
  "LOCATION:Room 4\\; 2nd floor",
  "DESCRIPTION:Join with Google Meet: https://meet.google.com/abc-defg-hij\\nThanks",
  "STATUS:CONFIRMED",
  "END:VEVENT",
  "END:VCALENDAR",
]);

describe("parseIcs", () => {
  it("reads a Google invitation", () => {
    expect(parseIcs(GOOGLE_INVITE)).toEqual({
      method: "REQUEST",
      uid: "abc123@google.com",
      sequence: 0,
      title: "Q3 review, final numbers",
      start: new Date("2026-12-30T10:00:00Z"),
      end: new Date("2026-12-30T10:30:00Z"),
      allDay: false,
      location: "Room 4; 2nd floor",
      joinUrl: "https://meet.google.com/abc-defg-hij",
      cancelled: false,
      organizer: { name: "Priya Shah", email: "priya.shah@acme.com" },
      attendees: [
        { name: "Priya Shah", email: "priya.shah@acme.com", partstat: "ACCEPTED" },
        { name: "alex@example.com", email: "alex@example.com", partstat: "NEEDS-ACTION" },
      ],
    });
  });

  it("reads a cancellation", () => {
    const ics = GOOGLE_INVITE.replace("METHOD:REQUEST", "METHOD:CANCEL").replace("SEQUENCE:0", "SEQUENCE:2");
    expect(parseIcs(ics)).toMatchObject({ method: "CANCEL", cancelled: true, sequence: 2 });
  });

  it("converts a named time zone, across daylight saving", () => {
    const at = (value: string) =>
      parseIcs(crlf(["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:u1", `DTSTART;TZID=America/New_York:${value}`, "END:VEVENT", "END:VCALENDAR"]))!.start;
    expect(at("20261230T090000")).toEqual(new Date("2026-12-30T14:00:00Z"));
    expect(at("20260701T090000")).toEqual(new Date("2026-07-01T13:00:00Z"));
  });

  it("falls back to the calendar's own zone for a Windows zone name", () => {
    const ics = crlf([
      "BEGIN:VCALENDAR",
      "METHOD:REQUEST",
      "BEGIN:VTIMEZONE",
      "TZID:India Standard Time",
      "BEGIN:STANDARD",
      "DTSTART:16010101T000000",
      "TZOFFSETFROM:+0530",
      "TZOFFSETTO:+0530",
      "END:STANDARD",
      "END:VTIMEZONE",
      "BEGIN:VEVENT",
      "UID:040000008200E00074C5B7101A82E008",
      'DTSTART;TZID="India Standard Time":20261230T150000',
      'DTEND;TZID="India Standard Time":20261230T160000',
      "SUMMARY;LANGUAGE=en-US:Budget sync",
      "LOCATION:https://teams.microsoft.com/l/meetup-join/19%3ameeting",
      "END:VEVENT",
      "END:VCALENDAR",
    ]);
    expect(parseIcs(ics)).toMatchObject({
      start: new Date("2026-12-30T09:30:00Z"),
      end: new Date("2026-12-30T10:30:00Z"),
      title: "Budget sync",
      joinUrl: "https://teams.microsoft.com/l/meetup-join/19%3ameeting",
    });
  });

  it("reads an all-day event, and folded lines", () => {
    const ics = crlf([
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:offsite",
      "DTSTART;VALUE=DATE:20270115",
      "DTEND;VALUE=DATE:20270117",
      "SUMMARY:Team off",
      " site in Lisbon",
      "END:VEVENT",
      "END:VCALENDAR",
    ]);
    expect(parseIcs(ics)).toMatchObject({
      title: "Team offsite in Lisbon",
      allDay: true,
      start: new Date("2027-01-15T00:00:00Z"),
      end: new Date("2027-01-17T00:00:00Z"),
    });
  });

  it("gives up without a UID or a start, and ignores alarms inside the event", () => {
    expect(parseIcs(crlf(["BEGIN:VCALENDAR", "BEGIN:VEVENT", "DTSTART:20261230T100000Z", "END:VEVENT", "END:VCALENDAR"]))).toBeNull();
    expect(parseIcs("not a calendar")).toBeNull();
    const withAlarm = GOOGLE_INVITE.replace("END:VEVENT", "BEGIN:VALARM\r\nACTION:DISPLAY\r\nSUMMARY:Reminder\r\nEND:VALARM\r\nEND:VEVENT");
    expect(parseIcs(withAlarm)?.title).toBe("Q3 review, final numbers");
  });
});
