import { describe, expect, it } from "vitest";
import {
  checkBriefing,
  checkSearchFilter,
  checkSmartReplies,
  checkSummary,
  checkText,
  SUMMARY_MAX_WORDS,
  zonedDayStart,
  type SearchFilterWire,
} from "./features";

const emptyFilter: SearchFilterWire = {
  statuses: [],
  types: [],
  priorities: [],
  account_names: [],
  label_names: [],
  vip_only: false,
  unread_only: false,
  has_attachment: false,
  date_from: null,
  date_to: null,
  from: null,
  query: null,
};
const scope = {
  accounts: [
    { id: "a1", name: "Work" },
    { id: "a2", name: "alex@morganadvisory.co" },
  ],
  labels: [{ id: "l1", name: "Clients" }],
  timeZone: "Asia/Kolkata",
};

describe("checkSummary", () => {
  it("joins lines and keeps a short summary as it is", () => {
    expect(checkSummary({ summary: "  Priya moved the review\n to Thursday.  " })).toBe("Priya moved the review to Thursday.");
  });

  it("cuts a long summary to the word limit", () => {
    const long = Array.from({ length: 90 }, (_, i) => `w${i}`).join(" ");
    const out = checkSummary({ summary: long })!;
    expect(out.endsWith("…")).toBe(true);
    expect(out.split(" ")).toHaveLength(SUMMARY_MAX_WORDS);
  });

  it("refuses an empty summary", () => {
    expect(checkSummary({ summary: "   " })).toBeNull();
  });
});

describe("checkSmartReplies", () => {
  it("keeps three different replies", () => {
    expect(checkSmartReplies({ replies: ["Sounds good.", "sounds good.", "Thursday works.", "Can we do Friday?", "Extra"] })).toEqual([
      "Sounds good.",
      "Thursday works.",
      "Can we do Friday?",
    ]);
  });

  it("needs three", () => {
    expect(checkSmartReplies({ replies: ["Yes", "", "Yes"] })).toBeNull();
  });

  it("shortens a long reply", () => {
    const out = checkSmartReplies({ replies: ["x".repeat(300), "b", "c"] })!;
    expect(out[0].length).toBe(120);
  });
});

describe("checkText", () => {
  it("keeps paragraphs and drops extra blank lines", () => {
    expect(checkText({ text: "Hi Priya,  \r\n\r\n\r\n\r\nThursday works.\n" })).toBe("Hi Priya,\n\nThursday works.");
  });

  it("refuses blank text", () => {
    expect(checkText({ text: "\n \n" })).toBeNull();
  });
});

describe("checkBriefing", () => {
  it("keeps up to three paragraphs", () => {
    expect(checkBriefing({ paragraphs: ["One.", " ", "Two.", "Three.", "Four."] })).toEqual(["One.", "Two.", "Three."]);
  });

  it("refuses an empty briefing", () => {
    expect(checkBriefing({ paragraphs: [] })).toBeNull();
  });
});

describe("zonedDayStart", () => {
  it("finds midnight in a zone ahead of UTC", () => {
    expect(zonedDayStart("2027-01-13", "Asia/Kolkata")?.toISOString()).toBe("2027-01-12T18:30:00.000Z");
  });

  it("finds midnight across a daylight-saving change", () => {
    // New York moves to daylight time on 14 March 2027; midnight that day is still EST.
    expect(zonedDayStart("2027-03-14", "America/New_York")?.toISOString()).toBe("2027-03-14T05:00:00.000Z");
    expect(zonedDayStart("2027-03-15", "America/New_York")?.toISOString()).toBe("2027-03-15T04:00:00.000Z");
  });

  it("refuses a date that doesn't exist", () => {
    expect(zonedDayStart("2027-02-30", "UTC")).toBeNull();
    expect(zonedDayStart("next tuesday", "UTC")).toBeNull();
  });
});

describe("checkSearchFilter", () => {
  it("maps names to ids and drops unknown ones", () => {
    const filter = checkSearchFilter(
      { ...emptyFilter, account_names: ["work", "Personal"], label_names: ["CLIENTS", "Nope"], statuses: ["needs_reply", "needs_reply"] },
      scope,
    );
    expect(filter).toEqual({ accountIds: ["a1"], labelIds: ["l1"], statuses: ["needs_reply"] });
  });

  it("turns local days into a range that covers the last day", () => {
    const filter = checkSearchFilter({ ...emptyFilter, date_from: "2027-01-11", date_to: "2027-01-13" }, scope);
    expect(filter.dateRange).toEqual({ from: "2027-01-10T18:30:00.000Z", to: "2027-01-13T18:29:59.999Z" });
  });

  it("drops dates it can't read and a range that ends before it starts", () => {
    expect(checkSearchFilter({ ...emptyFilter, date_from: "yesterday" }, scope).dateRange).toBeUndefined();
    expect(checkSearchFilter({ ...emptyFilter, date_from: "2027-01-13", date_to: "2027-01-10" }, scope).dateRange).toEqual({
      from: "2027-01-12T18:30:00.000Z",
    });
  });

  it("keeps sender and text, trimmed, and leaves out what wasn't asked", () => {
    expect(checkSearchFilter({ ...emptyFilter, from: "  amazon ", query: "invoice\nQ4", unread_only: true }, scope)).toEqual({
      from: "amazon",
      query: "invoice Q4",
      unreadOnly: true,
    });
    expect(checkSearchFilter(emptyFilter, scope)).toEqual({});
  });
});
