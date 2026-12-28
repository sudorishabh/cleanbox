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
  /** The mock records it on the thread. Sending through the provider arrives in Milestone 3. */
  send(email: OutgoingEmail): Promise<{ threadId?: ID; scheduledFor?: string }>;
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
  draftReply(threadId: ID, tone: ReplyTone): Promise<string>;
  rewrite(text: string, mode: RewriteMode): Promise<string>;
}

export interface CalendarService {
  getMeetings(range?: { from: string; to: string }): Promise<Meeting[]>;
  addToCalendar(id: ID): Promise<Meeting>;
  rsvp(id: ID, value: Rsvp): Promise<Meeting>;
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
