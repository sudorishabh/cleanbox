import type { Provider } from "@clearbox/shared";

/**
 * The provider adapter contract (design §4). Everything above packages/providers deals
 * only with these types. OAuth and reading came in M2, changes, push and writing in M3;
 * calendar methods join in M7.
 */

export interface TokenSet {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
  scopes: string[];
}

export interface MailboxProfile {
  /** Google "sub" / Microsoft "oid". */
  providerAccountId: string;
  email: string;
  name?: string;
}

/** What an adapter needs to make a call. Tokens are refreshed lazily behind getAccessToken. */
export interface ProviderContext {
  mailboxId: string;
  getAccessToken(): Promise<string>;
  signal?: AbortSignal;
}

export interface Page<T> {
  items: T[];
  nextPageToken?: string;
  /** Estimated total, for the onboarding progress bar. */
  estimatedTotal?: number;
}

export interface Address {
  name?: string;
  email: string;
}

/** Metadata only: enough to build a thread row and run deterministic signals. */
export interface ProviderMessageMeta {
  providerMessageId: string;
  providerThreadId: string;
  internetMessageId?: string;
  inReplyTo?: string;
  subject: string;
  snippet: string;
  from: Address;
  to: Address[];
  cc: Address[];
  sentAt: Date;
  /** The provider says the mailbox owner sent it (Gmail SENT label / Outlook sentitems). */
  sentByUser: boolean;
  /** Gmail labelIds / Outlook categories plus the well-known folder. */
  labels: string[];
  inInbox: boolean;
  isSpam: boolean;
  isRead: boolean;
  /** Gmail STARRED / Outlook flagged. */
  isStarred: boolean;
  attachments: { filename: string; mimeType: string; sizeBytes: number }[];
  listUnsubscribe?: { url?: string; mailto?: string; oneClick: boolean };
  /** Present on mailing-list mail. */
  listId?: string;
  /** Auto-Submitted, Precedence: bulk/list/junk or an auto-reply header. */
  automated: boolean;
  hasCalendarPart: boolean;
  providerCategoryHint?: "promotions" | "social" | "updates" | "forums" | "focused" | "other";
}

export interface MessageBody {
  providerMessageId: string;
  /** Plain text; HTML is converted, so nothing from the email is ever rendered as markup. */
  text: string;
  /** Raw text/calendar part when it is inline. */
  calendarIcs?: string;
}

/** What changed since a cursor: the threads to re-read, or a cursor too old to use. */
export type ChangeSet =
  | {
      kind: "changes";
      providerThreadIds: string[];
      /**
       * Messages deleted for good, when the provider names only the message (Graph delta).
       * Sync re-reads the threads they belonged to.
       */
      removedMessageIds?: string[];
      nextCursor: string;
    }
  /** The provider no longer has the history (Gmail 404, Graph 410); a resync is needed. */
  | { kind: "resync-required" };

/** Where push notifications go: a Pub/Sub topic (Gmail) or an HTTPS webhook (Graph). */
export type WatchTarget =
  | { kind: "pubsub"; topicName: string }
  | {
      kind: "webhook";
      notificationUrl: string;
      lifecycleUrl: string;
      /** Echoed back on every notification, so the webhook can tell real ones apart. */
      clientState: string;
    };

/** Push notifications for a mailbox (Gmail users.watch / a Graph subscription). */
export interface WatchState {
  /** The Graph subscription id; Gmail has one watch per mailbox and no id. */
  watchId?: string;
  expiresAt: Date;
  /** An existing subscription was extended: it keeps the clientState it was created with. */
  renewed?: boolean;
}

/** A change made in Clearbox, mirrored to the provider (design §4, action mapping). */
export type MailAction =
  | { kind: "archive" }
  | { kind: "unarchive" }
  | { kind: "spam" }
  | { kind: "not-spam" }
  | { kind: "read"; value: boolean }
  | { kind: "star"; value: boolean };

/** A plain-text message to send or save as a draft. */
export interface OutgoingMime {
  from: Address;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  /** For a reply: keeps it in the conversation at the provider and in other mail apps. */
  reply?: { providerThreadId: string; inReplyTo?: string; references: string[] };
}

/** The mailbox owner's answer to an invitation. */
export type InvitationRsvp = "accepted" | "tentative" | "declined" | "needs_action";

export interface InvitationDetails {
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  location?: string;
  joinUrl?: string;
  organizer: Address;
  attendees: Address[];
}

/** A calendar invitation carried by a message (Gmail: its .ics part; Outlook: an eventMessage). */
export type Invitation =
  | ({
      kind: "request";
      /** The iCalendar UID every copy of the event shares. */
      icalUid: string;
      rsvp: InvitationRsvp;
      /** The event on the owner's calendar, when the provider put it there. */
      providerEventId?: string;
    } & InvitationDetails)
  | {
      kind: "cancel";
      icalUid?: string;
      /** Missing when the provider removed the event with the cancellation. */
      details?: InvitationDetails;
    };

/** An event to put on the owner's calendar. */
export interface NewEvent {
  title: string;
  start: Date;
  /** Exclusive; for an all-day event, midnight UTC after the last day. */
  end: Date;
  allDay: boolean;
  location?: string;
  /** When set and that event is already on the calendar, it's returned instead of a copy. */
  icalUid?: string;
}

export interface SentMessage {
  providerMessageId: string;
  providerThreadId: string;
}

export interface MailProvider {
  readonly provider: Provider;

  /** The scopes Clearbox asks for; a grant without `requiredScopes` is refused. */
  readonly scopes: readonly string[];
  readonly requiredScopes: readonly string[];

  // OAuth
  authorizeUrl(p: { state: string; codeChallenge: string; redirectUri: string; loginHint?: string }): string;
  exchangeCode(p: { code: string; codeVerifier: string; redirectUri: string }): Promise<{ tokens: TokenSet; profile: MailboxProfile }>;
  /** Returns new tokens; `refreshToken` is the old one unless the provider rotated it. */
  refresh(refreshToken: string): Promise<TokenSet>;
  revoke(token: string): Promise<void>;

  // Reading
  /** Threads with any message since `since`, newest first. */
  listThreadIds(ctx: ProviderContext, p: { since: Date; pageToken?: string; pageSize: number }): Promise<Page<string>>;
  /** Every message of a thread, oldest first, metadata only. */
  getThread(ctx: ProviderContext, providerThreadId: string): Promise<ProviderMessageMeta[]>;
  getBodies(ctx: ProviderContext, providerMessageIds: string[]): Promise<MessageBody[]>;
  /**
   * The cursor incremental sync starts from (Gmail historyId, Graph delta links). `since`
   * is the start of the sync window: Graph tracks changes to mail received after it.
   */
  currentCursor(ctx: ProviderContext, p: { since: Date }): Promise<string>;
  /** Free-text search at the provider; returns provider thread ids. */
  search(ctx: ProviderContext, text: string, limit: number): Promise<string[]>;
  /** The threads changed since `cursor`. */
  getChanges(ctx: ProviderContext, cursor: string): Promise<ChangeSet>;

  // Push (switched on by configuration)
  /** Starts push, or renews the watch named by `current`. */
  watch(ctx: ProviderContext, target: WatchTarget, current?: { watchId?: string }): Promise<WatchState>;
  stopWatch(ctx: ProviderContext, watchId?: string): Promise<void>;

  // Writing
  /** Applies the actions to a whole thread in one call. Idempotent. */
  applyActions(ctx: ProviderContext, providerThreadId: string, actions: MailAction[]): Promise<void>;
  send(ctx: ProviderContext, mail: OutgoingMime): Promise<SentMessage>;
  /** Send later: the message lives only in the provider's Drafts folder until it's sent. */
  createDraft(ctx: ProviderContext, mail: OutgoingMime): Promise<{ providerDraftId: string }>;
  /** Throws ProviderError("not-found") if the user deleted the draft. */
  sendDraft(ctx: ProviderContext, providerDraftId: string): Promise<SentMessage>;

  // Calendar (M7). Calls the grant doesn't allow throw "forbidden", never "auth-revoked".
  /** The invitation in a message, or null when it carries none (or only a reply to one). */
  getInvitation(ctx: ProviderContext, providerMessageId: string, owner: string): Promise<Invitation | null>;
  /**
   * Answers an invitation as `owner`, telling the organizer. Throws "not-found" when the
   * event isn't on the owner's calendar.
   */
  rsvp(
    ctx: ProviderContext,
    p: { icalUid: string; providerEventId?: string; owner: string },
    value: Exclude<InvitationRsvp, "needs_action">,
  ): Promise<void>;
  /** Puts an event on the owner's primary calendar, without inviting anyone. */
  addEvent(ctx: ProviderContext, event: NewEvent): Promise<{ providerEventId: string }>;
}

export type ProviderErrorCode =
  | "rate-limited"
  | "auth-revoked"
  | "not-found"
  | "cursor-expired"
  | "invalid-request"
  | "transient"
  /** A calendar call the grant doesn't allow (scope unticked, API off). Mail access is unaffected. */
  | "forbidden";

/** Every adapter throws only this, so retry and reconnect logic lives in one place. */
export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    /** Status codes and endpoint names only, never response bodies (they can carry email content). */
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}
