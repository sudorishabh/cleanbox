import { json, OWNER, type Folder, type MailboxModel, type ModelMessage, type Person } from "./model";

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

function toGmail(m: ModelMessage, withBody = false) {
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
    payload: { mimeType: "text/plain", headers, body: withBody ? { size: m.text.length, data: b64(m.text) } : { size: m.text.length } },
  };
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
      if (!thread[2]) return json({ id: thread[1], messages: messages.map((m) => toGmail(m)) });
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
      return m ? json(toGmail(m, true)) : json({ error: { code: 404 } }, 404);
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
