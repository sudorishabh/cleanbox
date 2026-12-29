/**
 * One mailbox, held in memory, that both fake servers serve: the fake Gmail API speaks
 * labels and history ids, the fake Graph API folders and delta links. The contract tests
 * change the model the way a person in Gmail or Outlook would, then check that each
 * adapter reports the same thing.
 */

export type Folder = "inbox" | "archive" | "junk" | "sent" | "trash" | "drafts";

export interface Person {
  name?: string;
  email: string;
}

export interface ModelMessage {
  id: string;
  thread: string;
  folder: Folder;
  /** Written by the mailbox owner. */
  outgoing: boolean;
  read: boolean;
  starred: boolean;
  from: Person;
  to: Person[];
  subject: string;
  text: string;
  date: Date;
  /** RFC 5322 Message-ID, without angle brackets. */
  messageId: string;
  inReplyTo?: string;
  /** A calendar invitation (or its cancellation) for the event with this UID. */
  invite?: { uid: string; method: "REQUEST" | "CANCEL"; asAttachment?: boolean };
}

export type ModelRsvp = "needs_action" | "accepted" | "tentative" | "declined";

/** An event on the owner's calendar. Both providers put invitations there on arrival. */
export interface ModelEvent {
  id: string;
  uid: string;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  location?: string;
  organizer: Person;
  attendees: Person[];
  /** The owner's answer. */
  response: ModelRsvp;
  cancelled: boolean;
  /** Answers sent to the organizer. */
  responsesSent: number;
}

interface Change {
  version: number;
  id: string;
  thread: string;
  from?: Folder;
  to?: Folder;
}

export const OWNER: Person = { name: "Alex Rivera", email: "alex@example.com" };
export const DAY = 86_400_000;

export class MailboxModel {
  readonly messages = new Map<string, ModelMessage>();
  /** The owner's primary calendar, by event id. */
  readonly events = new Map<string, ModelEvent>();
  readonly now = new Date("2026-12-29T10:00:00Z");
  version = 100;
  /** History older than this is gone: Gmail answers 404, Graph 410. */
  floor = 100;
  private readonly log: Change[] = [];
  private seq = 0;
  /** The next request fails with this, once. */
  failNext?: { status: number; headers?: Record<string, string>; body?: unknown };

  nextId(prefix: string) {
    return `${prefix}${++this.seq}`;
  }

  private record(m: ModelMessage, from: Folder | undefined, to: Folder | undefined) {
    this.version++;
    this.log.push({ version: this.version, id: m.id, thread: m.thread, from, to });
  }

  add(fields: Partial<ModelMessage> & Pick<ModelMessage, "thread" | "folder" | "subject">): ModelMessage {
    const id = fields.id ?? this.nextId("m");
    const m: ModelMessage = {
      id,
      outgoing: false,
      read: false,
      starred: false,
      from: OWNER,
      to: [],
      text: "",
      date: new Date(this.now),
      messageId: `${id}@mail.test`,
      ...fields,
    };
    this.messages.set(id, m);
    this.record(m, undefined, m.folder);
    return m;
  }

  update(id: string, change: (m: ModelMessage) => void) {
    const m = this.messages.get(id);
    if (!m) throw new Error(`no message ${id}`);
    const before = m.folder;
    change(m);
    this.record(m, before, m.folder);
  }

  remove(id: string) {
    const m = this.messages.get(id);
    if (!m) return;
    this.messages.delete(id);
    this.record(m, m.folder, undefined);
  }

  eventByUid(uid: string) {
    return [...this.events.values()].find((e) => e.uid === uid);
  }

  addEvent(fields: Omit<ModelEvent, "id" | "response" | "cancelled" | "responsesSent"> & Partial<ModelEvent>): ModelEvent {
    const e: ModelEvent = { id: this.nextId("ev-"), response: "needs_action", cancelled: false, responsesSent: 0, ...fields };
    this.events.set(e.id, e);
    return e;
  }

  /** An invitation arrives: the message, and the event the provider puts on the calendar. */
  invite(
    message: Partial<ModelMessage> & Pick<ModelMessage, "thread" | "subject">,
    event: Omit<ModelEvent, "id" | "response" | "cancelled" | "responsesSent" | "uid" | "title">,
    uid: string,
    method: "REQUEST" | "CANCEL" = "REQUEST",
  ): ModelMessage {
    const existing = this.eventByUid(uid);
    if (method === "CANCEL") {
      if (existing) existing.cancelled = true;
    } else if (existing) {
      Object.assign(existing, event, { title: message.subject });
    } else {
      this.addEvent({ ...event, uid, title: message.subject });
    }
    return this.add({ folder: "inbox", from: event.organizer, to: [OWNER], ...message, invite: { ...message.invite, uid, method } });
  }

  thread(thread: string) {
    return [...this.messages.values()].filter((m) => m.thread === thread);
  }

  changesSince(version: number) {
    return this.log.filter((c) => c.version > version);
  }

  expireHistory() {
    this.floor = this.version + 1;
  }

  /** Answers the injected failure, if any. */
  takeFailure(): Response | undefined {
    const f = this.failNext;
    if (!f) return undefined;
    this.failNext = undefined;
    return new Response(JSON.stringify(f.body ?? { error: {} }), { status: f.status, headers: { "content-type": "application/json", ...f.headers } });
  }
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The same starting mailbox for both providers. */
export function seed(model: MailboxModel) {
  const priya: Person = { name: "Priya Shah", email: "priya.shah@acme.com" };
  const ago = (days: number) => new Date(model.now.getTime() - days * DAY);
  const q3 = model.add({
    thread: "t-q3",
    folder: "sent",
    outgoing: true,
    read: true,
    from: OWNER,
    to: [priya],
    subject: "Q3 review",
    text: "Sharing the Q3 numbers before Thursday.",
    date: ago(3),
  });
  const reply = model.add({
    thread: "t-q3",
    folder: "inbox",
    from: priya,
    to: [OWNER],
    subject: "Re: Q3 review",
    text: "Can we move Thursday's review to 3pm?",
    date: ago(2),
    inReplyTo: q3.messageId,
  });
  model.add({
    thread: "t-digest",
    folder: "inbox",
    read: true,
    from: { email: "news@weekly.test" },
    to: [OWNER],
    subject: "Weekly digest",
    text: "Five things worth reading this week.",
    date: ago(1),
  });
  model.add({ thread: "t-spam", folder: "junk", from: { email: "win@prize.test" }, to: [OWNER], subject: "You won", text: "Claim now", date: ago(1) });
  model.add({ thread: "t-trash", folder: "trash", from: { email: "old@thing.test" }, to: [OWNER], subject: "Old thing", text: "Deleted", date: ago(1) });
  model.add({ thread: "t-old", folder: "archive", read: true, from: priya, to: [OWNER], subject: "Kickoff", text: "Welcome aboard", date: ago(40) });
  return { since: ago(30), q3, reply };
}
