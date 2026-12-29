import { describe, expect, it } from "vitest";
import { checkClassification, toEmailType, type ClassificationWire } from "./classification";

const good: ClassificationWire = {
  type: "task",
  response_expectation: "from_me",
  priority: { level: "high", reasons: ["Asks for approval by Friday"] },
  action_items: [{ text: "Approve the revised scope", due: "2027-01-08T17:00:00+00:00" }],
  meeting: null,
  reason: "Sofia asks you to approve a scope change.",
  confidence: 0.86,
};

describe("checkClassification", () => {
  it("accepts a valid answer unchanged", () => {
    expect(checkClassification(good)).toEqual(good);
  });

  it("trims over-long text and lists instead of failing", () => {
    const out = checkClassification({
      ...good,
      priority: { level: "low", reasons: ["a", "b", "c", "d"] },
      action_items: Array.from({ length: 7 }, (_, i) => ({ text: `${"x".repeat(200)}${i}`, due: null })),
      reason: "y".repeat(300),
    });
    expect(out?.priority.reasons).toHaveLength(3);
    expect(out?.action_items).toHaveLength(5);
    expect(out?.action_items[0]!.text.length).toBe(140);
    expect(out?.reason.length).toBe(200);
  });

  it("drops empty action items", () => {
    expect(checkClassification({ ...good, action_items: [{ text: "  ", due: null }] })?.action_items).toEqual([]);
  });

  it("fails on a bad date, a confidence out of range, or a non-web join link", () => {
    expect(checkClassification({ ...good, action_items: [{ text: "x", due: "next Friday" }] })).toBeNull();
    expect(checkClassification({ ...good, confidence: 1.4 })).toBeNull();
    const meeting = {
      title: "Sync",
      start: "2027-01-05T15:00:00Z",
      end: "2027-01-05T15:30:00Z",
      all_day: false,
      location: null,
      join_url: "javascript:alert(1)",
      change: "invite" as const,
    };
    expect(checkClassification({ ...good, type: "meeting", meeting })).toBeNull();
    expect(checkClassification({ ...good, type: "meeting", meeting: { ...meeting, join_url: "https://meet.example/abc" } })).not.toBeNull();
  });
});

describe("toEmailType", () => {
  it("maps none to a general conversation", () => {
    expect(toEmailType("none")).toBeNull();
    expect(toEmailType("receipt")).toBe("receipt");
  });
});
