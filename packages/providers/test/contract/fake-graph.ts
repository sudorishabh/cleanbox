import { json, OWNER, type Folder, type MailboxModel, type ModelEvent, type ModelMessage, type ModelRsvp, type Person } from "./model";

const GRAPH = "https://graph.microsoft.com/v1.0";
const WELL_KNOWN: Record<Folder, string> = {
  inbox: "inbox",
  archive: "archive",
  junk: "junkemail",
  sent: "sentitems",
  trash: "deleteditems",
  drafts: "drafts",
};
const FOLDER_OF = Object.fromEntries(Object.entries(WELL_KNOWN).map(([k, v]) => [v, k as Folder])) as Record<string, Folder>;
const folderId = (f: Folder) => `fid-${WELL_KNOWN[f]}`;

const recipient = (p: Person) => ({ emailAddress: { name: p.name ?? p.email, address: p.email } });

const GRAPH_RESPONSE: Record<ModelRsvp, string> = { needs_action: "notResponded", accepted: "accepted", tentative: "tentativelyAccepted", declined: "declined" };
const ACTION_RSVP: Record<string, ModelRsvp> = { accept: "accepted", tentativelyAccept: "tentative", decline: "declined" };
/** Graph's own format: UTC, seven fractional digits, no zone suffix. */
const graphTime = (d: Date) => ({ dateTime: d.toISOString().replace("Z", "").replace(/\.(\d{3})$/, ".$10000"), timeZone: "UTC" });

const toGraphEvent = (e: ModelEvent) => ({
  id: e.id,
  iCalUId: e.uid,
  subject: e.title,
  start: graphTime(e.start),
  end: graphTime(e.end),
  isAllDay: e.allDay,
  isCancelled: e.cancelled,
  location: { displayName: e.location ?? "" },
  onlineMeeting: null,
  organizer: recipient(e.organizer),
  attendees: e.attendees.map((p) => ({ ...recipient(p), type: "required" })),
  responseStatus: { response: GRAPH_RESPONSE[e.response] },
});

/** Invitations are eventMessages; with $expand, the event on the owner's calendar comes along. */
function eventFields(model: MailboxModel, m: ModelMessage, expand: boolean) {
  if (!m.invite) return {};
  const event = model.eventByUid(m.invite.uid);
  return {
    "@odata.type": "#microsoft.graph.eventMessage",
    meetingMessageType: m.invite.method === "CANCEL" ? "meetingCancelled" : "meetingRequest",
    ...(expand ? { event: event ? toGraphEvent(event) : null } : {}),
  };
}

function toGraph(m: ModelMessage, withBody = false) {
  return {
    id: m.id,
    conversationId: m.thread,
    internetMessageId: `<${m.messageId}>`,
    subject: m.subject,
    bodyPreview: m.text.slice(0, 100),
    from: recipient(m.from),
    toRecipients: m.to.map(recipient),
    ccRecipients: [],
    receivedDateTime: m.date.toISOString(),
    parentFolderId: folderId(m.folder),
    categories: [],
    isRead: m.read,
    isDraft: m.folder === "drafts",
    flag: { flagStatus: m.starred ? "flagged" : "notFlagged" },
    inferenceClassification: "focused",
    // Graph returns Internet headers only for mail that came in from outside.
    internetMessageHeaders: m.outgoing ? undefined : m.inReplyTo ? [{ name: "In-Reply-To", value: `<${m.inReplyTo}>` }] : [],
    attachments: [],
    ...(withBody ? { body: { contentType: "text", content: m.text.replace(/\n/g, "\r\n") } } : {}),
  };
}

const people = (list: unknown): Person[] =>
  ((list as { emailAddress: { address: string; name?: string } }[] | undefined) ?? []).map((r) => ({
    email: r.emailAddress.address.toLowerCase(),
    ...(r.emailAddress.name ? { name: r.emailAddress.name } : {}),
  }));

/** A fetch that answers like Microsoft Graph over the model. */
export function fakeGraph(model: MailboxModel) {
  const subscriptions = new Map<string, string>();

  return async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const failure = model.takeFailure();
    if (failure) return failure;
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v1\.0/, "");
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const prefer = String((init.headers as Record<string, string>)?.prefer ?? "");
    if (!prefer.includes('IdType="ImmutableId"')) return json({ error: { message: "fake graph: ids must be immutable" } }, 400);
    const q = (name: string) => url.searchParams.get(name);

    const folder = /^\/me\/mailFolders\/([a-z]+)$/.exec(path);
    if (method === "GET" && folder) {
      return FOLDER_OF[folder[1]!] ? json({ id: folderId(FOLDER_OF[folder[1]!]!) }) : json({ error: { code: "ErrorItemNotFound" } }, 404);
    }

    const delta = /^\/me\/mailFolders\/([a-z]+)\/messages\/delta$/.exec(path);
    if (method === "GET" && delta) {
      const f = FOLDER_OF[delta[1]!]!;
      const token = q("$deltatoken");
      const link = `${GRAPH}/me/mailFolders/${delta[1]}/messages/delta?$deltatoken=${model.version}`;
      if (token === null) {
        const since = /receivedDateTime ge (\S+)/.exec(q("$filter") ?? "")?.[1];
        const items = [...model.messages.values()].filter((m) => m.folder === f && (!since || m.date >= new Date(since)));
        return json({ value: items.map((m) => ({ id: m.id, conversationId: m.thread })), "@odata.deltaLink": link });
      }
      if (Number(token) < model.floor) return json({ error: { code: "SyncStateNotFound" } }, 410);
      const value: unknown[] = [];
      for (const c of model.changesSince(Number(token))) {
        if (c.to === f) value.push({ id: c.id, conversationId: c.thread });
        else if (c.from === f) value.push({ id: c.id, "@removed": { reason: "deleted" } });
      }
      return json({ value, "@odata.deltaLink": link });
    }

    if (method === "GET" && path === "/me/messages") {
      const filter = q("$filter") ?? "";
      let found = [...model.messages.values()];
      const since = /receivedDateTime ge (\S+)/.exec(filter)?.[1];
      const conversation = /conversationId eq '((?:[^']|'')*)'/.exec(filter)?.[1]?.replace(/''/g, "'");
      const internetId = /internetMessageId eq '((?:[^']|'')*)'/.exec(filter)?.[1];
      const search = q("$search")?.replace(/^"|"$/g, "").toLowerCase();
      if (since) found = found.filter((m) => m.date >= new Date(since));
      if (conversation !== undefined) found = found.filter((m) => m.thread === conversation);
      if (internetId) found = found.filter((m) => `<${m.messageId}>` === internetId);
      if (search) {
        const words = search.split(/\s+/);
        found = found.filter((m) => words.every((w) => `${m.subject} ${m.text}`.toLowerCase().includes(w)));
      }
      if (q("$orderby") === "receivedDateTime desc") found.sort((a, b) => b.date.getTime() - a.date.getTime());
      const skip = Number(q("$skip") ?? 0);
      const top = Number(q("$top") ?? 10);
      const page = found.slice(skip, skip + top);
      let nextLink: string | undefined;
      if (skip + top < found.length) {
        const next = new URL(url);
        next.searchParams.set("$skip", String(skip + top));
        nextLink = next.toString();
      }
      return json({
        value: page.map((m) => ({ ...toGraph(m), ...eventFields(model, m, false) })),
        ...(nextLink ? { "@odata.nextLink": nextLink } : {}),
        ...(q("$count") === "true" ? { "@odata.count": found.length } : {}),
      });
    }

    if (method === "POST" && path === "/me/messages") {
      const m = model.add({
        thread: model.nextId("t-new-"),
        folder: "drafts",
        outgoing: true,
        read: true,
        from: OWNER,
        to: people(body.toRecipients),
        subject: String(body.subject ?? ""),
        text: String((body.body as { content?: string })?.content ?? ""),
      });
      return json(toGraph(m), 201);
    }

    const message = /^\/me\/messages\/([^/]+)(?:\/([A-Za-z]+))?$/.exec(path);
    if (message) {
      const m = model.messages.get(decodeURIComponent(message[1]!));
      if (!m) return json({ error: { code: "ErrorItemNotFound" } }, 404);
      const action = message[2];
      if (!action && method === "GET") {
        const expand = (q("$expand") ?? "").includes("microsoft.graph.eventMessage/event");
        return json({ ...toGraph(m, (q("$select") ?? "").includes("body")), ...eventFields(model, m, expand) });
      }
      if (!action && method === "DELETE") {
        model.remove(m.id);
        return new Response(null, { status: 204 });
      }
      if (!action && method === "PATCH") {
        model.update(m.id, (x) => {
          if (typeof body.isRead === "boolean") x.read = body.isRead;
          const flag = (body.flag as { flagStatus?: string } | undefined)?.flagStatus;
          if (flag) x.starred = flag === "flagged";
        });
        return json(toGraph(m));
      }
      if (action === "move" && method === "POST") {
        const to = FOLDER_OF[String(body.destinationId)];
        if (!to) return json({ error: { code: "ErrorInvalidIdMalformed" } }, 400);
        model.update(m.id, (x) => (x.folder = to));
        return json(toGraph(m), 201);
      }
      if (action === "createReply" && method === "POST") {
        const msg = (body.message ?? {}) as Record<string, unknown>;
        const draft = model.add({
          thread: m.thread,
          folder: "drafts",
          outgoing: true,
          read: true,
          from: OWNER,
          to: msg.toRecipients ? people(msg.toRecipients) : [m.from],
          subject: String(msg.subject ?? `RE: ${m.subject}`),
          text: String((msg.body as { content?: string })?.content ?? ""),
          inReplyTo: m.messageId,
        });
        return json(toGraph(draft), 201);
      }
      if (action === "send" && method === "POST") {
        if (m.folder !== "drafts") return json({ error: { code: "ErrorInvalidRequest" } }, 400);
        model.update(m.id, (x) => (x.folder = "sent"));
        return new Response(null, { status: 202 });
      }
    }

    const eventAction = /^\/me\/events\/([^/]+)\/(accept|tentativelyAccept|decline)$/.exec(path);
    if (method === "POST" && eventAction) {
      const e = model.events.get(decodeURIComponent(eventAction[1]!));
      if (!e) return json({ error: { code: "ErrorItemNotFound" } }, 404);
      e.response = ACTION_RSVP[eventAction[2]!]!;
      if (body.sendResponse !== false) e.responsesSent++;
      return new Response(null, { status: 202 });
    }
    if (method === "POST" && path === "/me/events") {
      const start = body.start as { dateTime: string; timeZone: string };
      const end = body.end as { dateTime: string; timeZone: string };
      if (start.timeZone !== "UTC" || end.timeZone !== "UTC") return json({ error: { code: "fake graph: UTC only" } }, 400);
      const e = model.addEvent({
        uid: model.nextId("graph-uid-"),
        title: String(body.subject),
        start: new Date(`${start.dateTime}Z`),
        end: new Date(`${end.dateTime}Z`),
        allDay: body.isAllDay === true,
        ...((body.location as { displayName?: string } | undefined)?.displayName ? { location: (body.location as { displayName: string }).displayName } : {}),
        organizer: OWNER,
        attendees: [],
        response: "accepted",
      });
      return json(toGraphEvent(e), 201);
    }

    if (path === "/subscriptions" && method === "POST") {
      const id = `sub-${subscriptions.size + 1}`;
      subscriptions.set(id, String(body.clientState));
      return json({ id, expirationDateTime: body.expirationDateTime }, 201);
    }
    const subscription = /^\/subscriptions\/([^/]+)$/.exec(path);
    if (subscription) {
      if (!subscriptions.has(subscription[1]!)) return json({ error: { code: "ResourceNotFound" } }, 404);
      if (method === "PATCH") return json({ id: subscription[1], expirationDateTime: body.expirationDateTime });
      if (method === "DELETE") {
        subscriptions.delete(subscription[1]!);
        return new Response(null, { status: 204 });
      }
    }

    return json({ error: { message: `fake graph: no route ${method} ${path}` } }, 400);
  };
}
