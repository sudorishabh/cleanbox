import type {
  Account,
  AccountColor,
  Category,
  CategoryCorrection,
  Counts,
  DailyBriefing,
  DailyStat,
  FollowUp,
  ID,
  Meeting,
  OutgoingEmail,
  Provider,
  ReplyTone,
  Rsvp,
  Rule,
  Settings,
  Thread,
  ThreadFilter,
  ThreadPatch,
} from "@/lib/types";

/**
 * Service contracts. The UI depends only on these interfaces; Phase 1 ships
 * mock implementations, and a real API client can implement them later.
 */

export type SignInProvider = "google" | "microsoft";

/** A provider account that can sign in to this Clearbox account. */
export interface SignInIdentity {
  method: SignInProvider;
  email: string;
}

/** The person signed in to Clearbox (separate from their connected mailboxes). */
export interface SessionUser {
  id: ID;
  email: string;
  name: string | null;
  timezone: string;
  identities: SignInIdentity[];
  /** What the server can run. Without an OpenAI key, `ai` is false and AI features are hidden. */
  features: { ai: boolean };
}

export interface AuthService {
  /** The signed-in user, or null when there is no valid session. */
  getSession(): Promise<SessionUser | null>;
  /** Where the browser goes to sign in; `next` is the app path to return to. */
  signInUrl(provider: SignInProvider, next?: string): string;
  /** Starts adding a provider to the signed-in account; resolves to the provider page to open. */
  startLink(provider: SignInProvider): Promise<string>;
  signOut(): Promise<void>;
}

/** One page of threads, newest first. `nextCursor` loads the next page; null at the end. */
export interface ThreadPage {
  threads: Thread[];
  nextCursor: string | null;
}

export interface EmailService {
  getThreads(filter: ThreadFilter, options?: { cursor?: string }): Promise<ThreadPage>;
  getThread(id: ID): Promise<Thread | null>;
  getCounts(filter?: Pick<ThreadFilter, "accountIds">): Promise<Counts>;
  /** Applies one patch to many threads and returns them updated. */
  updateThreads(ids: ID[], patch: ThreadPatch): Promise<Thread[]>;
  /** Restores earlier snapshots, used by Undo. */
  restoreThreads(snapshots: Thread[]): Promise<void>;
  setActionItem(threadId: ID, itemId: ID, done: boolean): Promise<void>;
  /** Records a user's correction of an AI category so the model can learn. */
  correctCategory(id: ID, correction: CategoryCorrection): Promise<Thread>;
  /** Turns natural language into structured filters. */
  parseSearch(text: string): Promise<ThreadFilter>;
  unsubscribe(threadId: ID): Promise<void>;
  /**
   * Sends now, or with `scheduledFor` saves it as a draft at the provider to send then
   * (`scheduledId` cancels it). The mock records it on the thread.
   */
  send(email: OutgoingEmail): Promise<{ threadId?: ID; scheduledFor?: string; scheduledId?: ID }>;
}

/** Notices from the server. They carry a kind and a thread link; the app words them. */
export type NotificationKind =
  | "send_later_failed"
  | "send_later_draft_missing"
  | "follow_up_due"
  | "snooze_wake"
  | "meeting_change"
  | "needs_reply";

export interface AppNotification {
  id: ID;
  kind: NotificationKind;
  threadId: ID | null;
  createdAt: string;
  readAt: string | null;
}

/** A Send later message waiting for its time. Its content lives in the provider's Drafts. */
export interface ScheduledSend {
  id: ID;
  accountId: ID;
  threadId: ID | null;
  sendAt: string;
  state: "scheduled" | "sending";
}

export interface ActivityService {
  listNotifications(): Promise<{ notifications: AppNotification[]; unreadCount: number }>;
  markNotificationsRead(ids: ID[]): Promise<void>;
  listScheduled(): Promise<ScheduledSend[]>;
  /** Stops the send; the draft stays in the provider's Drafts folder. */
  cancelScheduled(id: ID): Promise<void>;
}

/** What changed on the server, by id: the app refetches what it shows. */
export type LiveEvent =
  | { type: "threads.changed"; threadIds: ID[]; removedIds: ID[] }
  | { type: "mailbox.updated"; mailboxId: ID }
  | { type: "notification.created"; notificationId: ID };

export interface LiveService {
  /** Calls `onEvent` for each change until the returned function is called. */
  subscribe(onEvent: (event: LiveEvent) => void): () => void;
}

export interface SyncProgress {
  percent: number;
  label: string;
}

/** Where a connect or reconnect returns after the provider's consent screen. */
export type ConnectReturn = "/onboarding" | "/settings";

/**
 * The mock connects on the spot. The real API sends the browser to the provider's consent
 * screen, which comes back to `returnTo` with `?mailbox=<id>` or `?connect_error=<code>`.
 */
export type ConnectResult = { kind: "connected"; account: Account } | { kind: "redirect"; url: string };

/** The user's own data: download it, or delete the account. */
export interface DataService {
  /** Starts building an export; resolves to its id. */
  startExport(): Promise<ID>;
  exportState(id: ID): Promise<"pending" | "ready" | "failed">;
  /** Opening this downloads the export, once. */
  exportFileUrl(id: ID): string;
  /** Revokes every mailbox and deletes everything. The session ends with it. */
  deleteAccount(): Promise<void>;
}

export interface AccountService {
  list(): Promise<Account[]>;
  connect(provider: Provider, returnTo?: ConnectReturn): Promise<ConnectResult>;
  /** Starts a sync and resolves when it finishes. */
  sync(id: ID, onProgress?: (progress: SyncProgress) => void): Promise<Account>;
  /** Follows a sync that is already running (the first one, after connecting) until it finishes. */
  watchSync(id: ID, onProgress?: (progress: SyncProgress) => void): Promise<Account>;
  reconnect(id: ID, returnTo?: ConnectReturn): Promise<ConnectResult>;
  remove(id: ID): Promise<void>;
  update(id: ID, patch: { color?: AccountColor; displayName?: string }): Promise<Account>;
}

export type RewriteMode = "rewrite" | "shorten" | "formal" | "friendly" | "grammar";

export interface AiService {
  getBriefing(): Promise<DailyBriefing>;
  /** A thread's summary, or null when it's too short to need one. */
  getSummary(threadId: ID): Promise<string | null>;
  /** Three one-tap replies to the last message. */
  getSmartReplies(threadId: ID, tone: ReplyTone): Promise<[string, string, string]>;
  draftReply(threadId: ID, tone: ReplyTone): Promise<string>;
  rewrite(text: string, mode: RewriteMode): Promise<string>;
  /** A follow-up email for someone who hasn't replied, for the user to review. */
  draftNudge(followUpId: ID, tone: ReplyTone): Promise<string>;
}

export interface CalendarService {
  getMeetings(range?: { from: string; to: string }): Promise<Meeting[]>;
  addToCalendar(id: ID): Promise<Meeting>;
  rsvp(id: ID, value: Exclude<Rsvp, "needs_action">): Promise<Meeting>;
}

export interface FollowUpService {
  list(): Promise<FollowUp[]>;
  /** "Remind me if no reply in N days." */
  create(threadId: ID, days: number): Promise<FollowUp>;
}

export interface StatsService {
  getWeekly(): Promise<DailyStat[]>;
}

export interface SettingsSnapshot {
  settings: Settings;
  /** Status/type overrides plus custom labels. */
  categories: Category[];
  rules: Rule[];
}

export interface SettingsService {
  get(): Promise<SettingsSnapshot>;
  save(snapshot: SettingsSnapshot): Promise<SettingsSnapshot>;
}
