import { json, OWNER, type Folder, type MailboxModel, type ModelMessage, type ModelRsvp, type Person } from "./model";

const BASE = "/gmail/v1/users/me";
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const format = (p: Person) => (p.name ? `"${p.name}" <${p.email}>` : p.email);

/** Gmail keeps state in labels; the model keeps a folder and whether the owner wrote it. */
export function labelsOf(m: ModelMessage): string[] {
  const labels: string[] = m.outgoing ? ["SENT"] : [];
  const byFolder: Partial<Record<Folder, string>> = { inbox: "INBOX", junk: "SPAM", trash: "TRASH", drafts: "DRAFT" };
  if (byFolder[m.folder]) labels.push(byFolder[m.folder]!);
  if (!m.read) labels.push("UNREAD");
  if (m.starred) labels.push("STARRED");
  return labels;
}

function folderOf(labels: Set<string>, outgoing: boolean): Folder {
  if (labels.has("DRAFT")) return "drafts";
  if (labels.has("TRASH")) return "trash";
  if (labels.has("SPAM")) return "junk";
  if (labels.has("INBOX")) return "inbox";
  return outgoing ? "sent" : "archive";
}

const CALENDAR = "/calendar/v3/calendars/primary/events";
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const day = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");
const GOOGLE_STATUS: Record<ModelRsvp, string> = { needs_action: "needsAction", accepted: "accepted", tentative: "tentative", declined: "declined" };
const FROM_GOOGLE = Object.fromEntries(Object.entries(GOOGLE_STATUS).map(([k, v]) => [v, k as ModelRsvp]));

/** The text/calendar part an organizer's mail app writes: the event as sent, the owner not yet answered. */
function icsOf(model: MailboxModel, m: ModelMessage): string {
  const e = model.eventByUid(m.invite!.uid)!;
  const when = (name: string, d: Date) => (e.allDay ? `${name};VALUE=DATE:${day(d)}` : `${name}:${stamp(d)}`);
  const who = (p: Person, partstat: string) => `ATTENDEE;PARTSTAT=${partstat}${p.name ? `;CN=${p.name}` : ""}:mailto:${p.email}`;
  return [
    "BEGIN:VCALENDAR",
    `METHOD:${m.invite!.method}`,
    "BEGIN:VEVENT",
    `UID:${e.uid}`,
    when("DTSTART", e.start),
    when("DTEND", e.end),
    `SUMMARY:${e.title}`,
    ...(e.location ? [`LOCATION:${e.location}`] : []),
    `ORGANIZER${e.organizer.name ? `;CN=${e.organizer.name}` : ""}:mailto:${e.organizer.email}`,
    ...e.attendees.map((p) => who(p, p.email === OWNER.email ? "NEEDS-ACTION" : "ACCEPTED")),
    ...(m.invite!.method === "CANCEL" ? ["STATUS:CANCELLED"] : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}

function toGmail(model: MailboxModel, m: ModelMessage, withBody = false) {
  const headers = [
    { name: "From", value: format(m.from) },
    { name: "To", value: m.to.map(format).join(", ") },
    { name: "Subject", value: m.subject },
    { name: "Message-ID", value: `<${m.messageId}>` },
    ...(m.inReplyTo ? [{ name: "In-Reply-To", value: `<${m.inReplyTo}>` }] : []),
  ];
  return {
    id: m.id,
    threadId: m.thread,
    labelIds: labelsOf(m),
    snippet: m.text.slice(0, 100),
    internalDate: String(m.date.getTime()),
    payload: m.invite ? withInvite(model, m, headers, withBody) : { mimeType: "text/plain", headers, body: textBody(m, withBody) },
  };
}

const textBody = (m: ModelMessage, withBody: boolean) => (withBody ? { size: m.text.length, data: b64(m.text) } : { size: m.text.length });

/** An invitation: the text, then the calendar inline or as an invite.ics attachment. */
function withInvite(model: MailboxModel, m: ModelMessage, headers: { name: string; value: string }[], withBody: boolean) {
  const ics = icsOf(model, m);
  const calendar = m.invite!.asAttachment
    ? { mimeType: "application/ics", filename: "invite.ics", headers: [], body: { size: ics.length, attachmentId: `att-${m.id}` } }
    : { mimeType: "text/calendar", filename: "", headers: [], body: withBody ? { size: ics.length, data: b64(ics) } : { size: ics.length } };
  return {
    mimeType: "multipart/mixed",
    headers,
    body: { size: 0 },
    parts: [{ mimeType: "text/plain", filename: "", headers: [], body: textBody(m, withBody) }, calendar],
  };
}

/** The owner's copy of an event, as Google Calendar returns it. */
const toGoogleEvent = (e: NonNullable<ReturnType<MailboxModel["eventByUid"]>>) => ({
  id: e.id,
  iCalUID: e.uid,
  status: e.cancelled ? "cancelled" : "confirmed",
  summary: e.title,
  attendees: e.attendees.map((p) => ({
    email: p.email,
    ...(p.email === OWNER.email ? { self: true, responseStatus: GOOGLE_STATUS[e.response] } : { responseStatus: "accepted" }),
  })),
});

/** Google Calendar's events.list, patch and insert, on the model's calendar. */
function calendarRoute(model: MailboxModel, url: URL, method: string, body: Record<string, unknown>): Response {
  const rest = url.pathname.slice(CALENDAR.length);
  if (method === "GET" && rest === "") {
    const uid = url.searchParams.get("iCalUID");
    const items = [...model.events.values()].filter((e) => !uid || e.uid === uid).map(toGoogleEvent);
    return json({ items });
  }
  const one = /^\/([^/]+)$/.exec(rest);
  if (method === "PATCH" && one) {
    const e = model.events.get(decodeURIComponent(one[1]!));
    if (!e) return json({ error: { code: 404 } }, 404);
    const attendees = body.attendees as { email: string; responseStatus: string }[] | undefined;
    // Without attendeesOmitted, a one-attendee list would remove every other guest.
    if (body.attendeesOmitted !== true || attendees?.length !== 1 || attendees[0]!.email !== OWNER.email) {
      return json({ error: { code: 400, message: "fake calendar: patch only the owner's response" } }, 400);
    }
    e.response = FROM_GOOGLE[attendees[0]!.responseStatus]!;
    if (url.searchParams.get("sendUpdates") === "all") e.responsesSent++;
    return json(toGoogleEvent(e));
  }
  if (method === "POST" && rest === "") {
    const start = body.start as { date?: string; dateTime?: string };
    const end = body.end as { date?: string; dateTime?: string };
    const e = model.addEvent({
      uid: model.nextId("google-uid-"),
      title: String(body.summary),
      start: new Date(start.date ? `${start.date}T00:00:00Z` : start.dateTime!),
      end: new Date(end.date ? `${end.date}T00:00:00Z` : end.dateTime!),
      allDay: Boolean(start.date),
      ...(body.location ? { location: String(body.location) } : {}),
      organizer: OWNER,
      attendees: [],
      response: "accepted",
    });
    return json(toGoogleEvent(e));
  }
  return json({ error: { message: `fake calendar: no route ${method} ${rest}` } }, 400);
}

/** Reads what buildRawMessage wrote: headers, then a base64 text/plain body. */
function parseRaw(raw: string) {
  const text = Buffer.from(raw, "base64url").toString("utf8");
  const [head, body = ""] = text.split("\r\n\r\n");
  const header = (name: string) => new RegExp(`^${name}: (.*)$`, "mi").exec(head!)?.[1]?.trim();
  const decodeWord = (v: string) => v.replace(/=\?UTF-8\?B\?([^?]+)\?=\s*/g, (_m, b: string) => Buffer.from(b, "base64").toString("utf8"));
  const people = (v: string | undefined) =>
    (v ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => ({ email: (/<([^>]+)>/.exec(s)?.[1] ?? s).toLowerCase() }));
  return {
    to: people(header("To")),
    subject: decodeWord(header("Subject") ?? ""),
    inReplyTo: header("In-Reply-To")?.replace(/^<|>$/g, ""),
    text: Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8"),
  };
}

const visible = (m: ModelMessage) => m.folder !== "junk" && m.folder !== "trash" && m.folder !== "drafts";
const newest = (msgs: ModelMessage[]) => Math.max(...msgs.map((m) => m.date.getTime()));

/** A fetch that answers like the Gmail API over the model. */
export function fakeGmail(model: MailboxModel) {
  const drafts = new Map<string, string>();

  return async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const failure = model.takeFailure();
    if (failure) return failure;
    const url = new URL(String(input));
    const path = url.pathname.slice(BASE.length);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    if (url.pathname.startsWith(CALENDAR)) return calendarRoute(model, url, method, body);

    if (method === "GET" && path === "/threads") {
      const q = url.searchParams.get("q") ?? "";
      const after = /after:(\d+)/.exec(q);
      const matches = (m: ModelMessage) =>
        after ? m.date.getTime() >= Number(after[1]) * 1000 : `${m.subject} ${m.text}`.toLowerCase().includes(q.toLowerCase());
      const threads = new Map<string, ModelMessage[]>();
      for (const m of model.messages.values()) if (visible(m) && matches(m)) threads.set(m.thread, [...(threads.get(m.thread) ?? []), m]);
      const ids = [...threads.entries()].sort((a, b) => newest(b[1]) - newest(a[1])).map(([id]) => id);
      const start = Number(url.searchParams.get("pageToken") ?? 0);
      const size = Number(url.searchParams.get("maxResults") ?? 100);
      const page = ids.slice(start, start + size);
      return json({
        threads: page.map((id) => ({ id })),
        nextPageToken: start + size < ids.length ? String(start + size) : undefined,
        resultSizeEstimate: ids.length,
      });
    }

    const thread = /^\/threads\/([^/]+)(\/modify)?$/.exec(path);
    if (thread) {
      const messages = model.thread(decodeURIComponent(thread[1]!));
      if (messages.length === 0) return json({ error: { code: 404 } }, 404);
      if (!thread[2]) return json({ id: thread[1], messages: messages.map((m) => toGmail(model, m)) });
      const { addLabelIds = [], removeLabelIds = [] } = body as { addLabelIds?: string[]; removeLabelIds?: string[] };
      for (const m of messages) {
        if (m.folder === "drafts") continue;
        const labels = new Set(labelsOf(m));
        for (const l of addLabelIds) labels.add(l);
        for (const l of removeLabelIds) labels.delete(l);
        const next = { folder: folderOf(labels, m.outgoing), read: !labels.has("UNREAD"), starred: labels.has("STARRED") };
        if (next.folder !== m.folder || next.read !== m.read || next.starred !== m.starred) model.update(m.id, (x) => Object.assign(x, next));
      }
      return json({ id: thread[1] });
    }

    const message = /^\/messages\/([^/]+)$/.exec(path);
    if (method === "GET" && message) {
      const m = model.messages.get(decodeURIComponent(message[1]!));
      return m ? json(toGmail(model, m, true)) : json({ error: { code: 404 } }, 404);
    }
    const attachment = /^\/messages\/([^/]+)\/attachments\/([^/]+)$/.exec(path);
    if (method === "GET" && attachment) {
      const m = model.messages.get(decodeURIComponent(attachment[1]!));
      if (!m?.invite || attachment[2] !== `att-${m.id}`) return json({ error: { code: 404 } }, 404);
      const ics = icsOf(model, m);
      return json({ size: ics.length, data: b64(ics) });
    }

    if (path === "/profile") return json({ emailAddress: OWNER.email, historyId: String(model.version) });

    if (path === "/history") {
      const start = Number(url.searchParams.get("startHistoryId"));
      if (start < model.floor) return json({ error: { code: 404 } }, 404);
      const history = model.changesSince(start).map((c) => ({ id: String(c.version), messages: [{ id: c.id, threadId: c.thread }] }));
      return json({ history, historyId: String(model.version) });
    }

    const outgoing = (raw: string, threadId: unknown, folder: Folder) => {
      const parsed = parseRaw(raw);
      return model.add({
        thread: typeof threadId === "string" ? threadId : model.nextId("t-new-"),
        folder,
        outgoing: true,
        read: true,
        from: OWNER,
        to: parsed.to,
        subject: parsed.subject,
        text: parsed.text,
        inReplyTo: parsed.inReplyTo,
      });
    };

    if (method === "POST" && path === "/messages/send") {
      const m = outgoing(String(body.raw), body.threadId, "sent");
      return json({ id: m.id, threadId: m.thread });
    }
    if (method === "POST" && path === "/drafts") {
      const msg = body.message as { raw: string; threadId?: string };
      const m = outgoing(msg.raw, msg.threadId, "drafts");
      const draftId = `r-${m.id}`;
      drafts.set(draftId, m.id);
      return json({ id: draftId, message: { id: m.id, threadId: m.thread } });
    }
    if (method === "POST" && path === "/drafts/send") {
      const id = drafts.get(String(body.id));
      const m = id ? model.messages.get(id) : undefined;
      if (!m || m.folder !== "drafts") return json({ error: { code: 404 } }, 404);
      drafts.delete(String(body.id));
      model.update(m.id, (x) => (x.folder = "sent"));
      return json({ id: m.id, threadId: m.thread });
    }

    if (method === "POST" && path === "/watch") {
      return json({ historyId: String(model.version), expiration: String(model.now.getTime() + 7 * 86_400_000) });
    }
    if (method === "POST" && path === "/stop") return new Response(null, { status: 204 });

    return json({ error: { message: `fake gmail: no route ${method} ${path}` } }, 400);
  };
}
