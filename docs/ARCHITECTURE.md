# Phase 1 Architecture — AI Email Management Dashboard (UI only)

Working name: **Clearbox** (placeholder for `[App Name]`; defined once in `lib/config.ts`).

Status: **proposal, awaiting confirmation**. Nothing below is built yet.

---

## 0. Stack (adjusted to this repo)

The repo already runs **Next.js 16.5 (App Router) + React 19 + Tailwind v4 + pnpm**, so the
brief's "Vite + React Router" becomes Next.js routing. Everything else stays as briefed.

| Concern | Choice | Notes |
| --- | --- | --- |
| Framework / routing | Next.js 16 App Router | File-based routes replace React Router. Pages are thin server components that render client "views". |
| Styling | Tailwind v4 + CSS variables | Light/dark tokens in `globals.css`; category colors as tokens. |
| Components | shadcn/ui (Radix) | Copied into `components/ui`, owned by us. |
| Icons | lucide-react | |
| State | Zustand | UI + session state only; data comes from the service layer. `persist` for settings/accounts. |
| Toasts | sonner (shadcn) | Undo actions for destructive ops. |
| Command palette | cmdk (shadcn `Command`) | Ctrl/Cmd + K. |
| Drag & drop | @dnd-kit | Follow-ups Kanban, accessible keyboard dragging. |
| Rich text | Tiptap | Composer. |
| Charts | Recharts (shadcn `Chart`) | Weekly volume + response time. |
| Dates | date-fns | All mock dates relative to "now". |
| Theme | next-themes | light / dark / system. |

**Next.js-specific constraint:** `cacheComponents` is on, so reading `Date.now()` during render
blocks prerendering. All mock data is built lazily *inside async service calls* (client side), and
relative times render through a `useNow()` hook that reads the clock in an effect. No render-time
`new Date()`.

---

## 1. Site map

```
/                         → gate: no accounts ? /onboarding : /dashboard
/onboarding               Welcome → Connect Gmail / Outlook
   ?step=permissions|syncing|success&provider=gmail|outlook   (mock OAuth, one page, stepper)

(workspace shell: app sidebar + top bar + command palette + composer + toasts)
/dashboard                Briefing, stat cards, needs attention, timeline, follow-ups, weekly chart
/inbox                    3-pane: filter sidebar | thread list | empty reading pane
/inbox/[threadId]         same layout, reading pane shows Email Detail (full-screen on mobile)
   filters live in the URL: ?status=needs_reply&type=meeting&account=acc_work&q=...
/follow-ups               Kanban: Needs Reply → Waiting → Follow-up Due → Done
/calendar                 Meetings & Events, ?view=week|agenda
/settings                 → /settings/accounts
/settings/[section]       accounts | categories | rules | follow-ups | ai | notifications | appearance

Global overlays (any workspace route)
- Command palette (Ctrl/Cmd+K)   - Composer sheet (c / reply / forward / draft)
- Shortcut help dialog (?)       - Snooze / follow-up / recategorize popovers
```

Stat cards and sidebar items link into `/inbox?status=…`, so every number on the dashboard is a
deep link into a filtered inbox.

---

## 2. Component list

### Shared primitives (`components/common`)
- `CategoryChip` — one status or type: icon + label in its color. Single source of truth for category visuals.
- `CategoryIcon` — icon only, same mapping.
- `AccountDot` / `AccountBadge` — account color tag.
- `PriorityIndicator` — 3-bar glyph + `PriorityWhyTooltip` ("From your manager, mentions a deadline").
- `AiBadge`, `AiSurface` — the one AI indicator (Sparkles icon + subtle violet tint) wrapping all AI output.
- `Avatar` (initials + deterministic color), `RelativeTime`, `Kbd`.
- `EmptyState` (per-filter copy + illustration icon), `ErrorBanner` (disconnected account + Reconnect),
  `SyncIndicator`, `Skeletons` (list row, card, reading pane).

### Shell (`components/shell`)
`AppShell`, `AppNav` (Dashboard / Inbox / Follow-ups / Calendar / Settings), `TopBar` (search
trigger, sync indicator, compose, theme), `MobileNavDrawer`, `CommandPalette`, `ShortcutsDialog`,
`ThemeToggle`, `Providers` (theme, toaster, tooltip).

### Onboarding (`components/onboarding`)
`WelcomeHero`, `ProviderButton`, `PermissionsStep`, `SyncProgressStep`, `ConnectSuccessStep`,
`ConnectedAccountList`, `AccountColorPicker`.

### Dashboard (`components/dashboard`)
`DailyBriefingCard` (AI), `StatusStatCard` + `StatusStatGrid`, `NeedsAttentionList`,
`TodayTimeline` (meetings + events), `FollowUpsDueList`, `WeeklyActivityChart`.

### Inbox (`components/inbox`)
`InboxLayout` (resizable 3 panes → drawer/full-screen on small screens), `FilterSidebar`
(`SidebarSection`, `SidebarItem` with count), `FilterBar` (`FilterChip`, "Clear all", NL search
input that turns into chips), `ThreadList` (virtualized if needed), `ThreadListItem`,
`BulkActionBar` (done, snooze, recategorize, spam), `SnoozeMenu`, `RecategorizeMenu`,
`UnsubscribeSuggestion`.

### Email detail (`components/thread`)
`ReadingPane`, `ThreadHeader` (subject, chips, priority), `AiSummary` (collapsible),
`ActionItemsChecklist`, `DetectedMeetingCard` ("Add to calendar"), `MessageItem`
(collapsible per message), `AttachmentList`, `SmartReplies` (3 chips + "Draft full reply"),
`ThreadActions` (reply, forward, snooze/remind, set follow-up, done, change category),
`CategoryCorrection` ("Not a meeting" → toast "Got it, we'll learn from this"),
`FollowUpNudgeCard` (suggested nudge).

### Follow-ups (`components/follow-ups`)
`FollowUpBoard`, `BoardColumn`, `FollowUpCard`, `CardDragOverlay`.

### Calendar (`components/calendar`)
`CalendarToolbar` (week nav, view toggle), `WeekView`, `AgendaView`, `CalendarEventBlock`,
`EventDetailPopover` (link back to source email).

### Composer (`components/composer`)
`ComposerSheet`, `RecipientInput`, `RichTextEditor` + `EditorToolbar`, `AiAssistMenu`
(rewrite, shorten, more formal/friendly, fix grammar), `ScheduleSendMenu`, `FollowUpReminderToggle`.

### Settings (`components/settings`)
`SettingsNav`, `AccountsSettings`, `CategoriesSettings` (rename, recolor, add custom),
`RulesSettings` + `RuleEditor`, `FollowUpSettings`, `AiSettings` (per-feature toggles, reply tone),
`NotificationSettings`, `AppearanceSettings`.

---

## 3. TypeScript data model (`lib/types`)

The list unit is the **Thread** (a conversation, 1–6 messages). Action status, type and priority
belong to the thread, because that is what the user acts on. A single `EmailMessage` is one
message inside a thread.

```ts
// ---------- Shared ----------
export type ID = string;
export type ISODateString = string;

export interface Person {
  name: string;
  email: string;
  isVip?: boolean;
  /** e.g. "Your manager", used in priority reasons */
  relationship?: string;
}

// ---------- Accounts ----------
export type Provider = "gmail" | "outlook";
export type SyncState = "synced" | "syncing" | "error" | "disconnected";
export type AccountColor = "coral" | "blue" | "violet" | "teal" | "amber" | "pink";

export interface Account {
  id: ID;
  provider: Provider;
  email: string;
  displayName: string;        // "Personal", "Work"
  color: AccountColor;
  syncState: SyncState;
  lastSyncedAt: ISODateString | null;
  errorMessage?: string;      // shown in ErrorBanner when disconnected
  connectedAt: ISODateString;
}

// ---------- Categories ----------
export type ActionStatus =
  | "needs_reply"
  | "waiting"
  | "follow_up_due"
  | "reminder"
  | "fyi"
  | "done";

export type EmailType =
  | "meeting"
  | "event"
  | "task"
  | "newsletter"
  | "receipt"
  | "promotion"
  | "spam";

export type CategoryKind = "status" | "type" | "label";
export type CategoryColor =
  | "rose" | "amber" | "orange" | "violet" | "sky" | "emerald"
  | "blue" | "indigo" | "teal" | "cyan" | "lime" | "pink" | "zinc";

/** Visual + naming config for a status, type or custom label. */
export interface Category {
  id: ID;                     // "status:needs_reply", "type:meeting", "label:lbl_1"
  kind: CategoryKind;
  key: ActionStatus | EmailType | string;
  name: string;               // user can rename
  color: CategoryColor;       // user can recolor
  icon: string;               // lucide icon name
  system: boolean;            // statuses/types can't be deleted
  order: number;
}

// ---------- Priority & AI ----------
export type PriorityLevel = "high" | "medium" | "low";

export interface Priority {
  level: PriorityLevel;
  score: number;              // 0–100
  reasons: string[];          // "From your manager", "Mentions a deadline"
}

export interface ActionItem {
  id: ID;
  text: string;
  done: boolean;
  dueAt?: ISODateString;
}

/** Everything the (mock) AI produced for a thread. Always rendered inside <AiSurface>. */
export interface ThreadInsights {
  summary: string;
  actionItems: ActionItem[];
  smartReplies: [string, string, string];
  categoryConfidence: number; // 0–1, low values show the "correct me" affordance
  unsubscribeSuggested?: boolean;
}

// ---------- Messages & threads ----------
export interface Attachment {
  id: ID;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

export interface EmailMessage {
  id: ID;
  threadId: ID;
  from: Person;
  to: Person[];
  cc?: Person[];
  sentAt: ISODateString;
  bodyText: string;
  bodyHtml?: string;
  attachments: Attachment[];
  isFromMe: boolean;
}

export interface Thread {
  id: ID;
  accountId: ID;
  subject: string;
  snippet: string;
  participants: Person[];
  messages: EmailMessage[];   // oldest → newest
  lastMessageAt: ISODateString;
  unread: boolean;
  starred: boolean;
  hasAttachments: boolean;

  status: ActionStatus;
  type: EmailType | null;     // null = general conversation, no type chip
  labelIds: ID[];             // custom labels
  priority: Priority;

  snoozedUntil?: ISODateString;   // status === "reminder"
  reminderNote?: string;
  followUpId?: ID;
  meetingId?: ID;
  insights?: ThreadInsights;
}

// ---------- Follow-ups ----------
export type FollowUpState = "pending" | "due" | "resolved";

/** A tracked expectation of a reply ("Remind me if no reply in 3 days"). */
export interface FollowUp {
  id: ID;
  threadId: ID;
  accountId: ID;
  state: FollowUpState;
  createdAt: ISODateString;
  dueAt: ISODateString;
  waitingOn: Person;
  suggestedNudge?: string;    // AI nudge draft
  boardOrder: number;         // position inside its Kanban column
}

// ---------- Meetings & events ----------
export type CalendarItemKind = "meeting" | "event" | "deadline";
export type MeetingChange = "invite" | "reschedule" | "cancellation" | "update";
export type Rsvp = "accepted" | "tentative" | "declined" | "needs_action";

export interface Meeting {
  id: ID;
  threadId: ID;               // link back to the source email
  accountId: ID;
  kind: CalendarItemKind;
  change: MeetingChange;
  title: string;
  start: ISODateString;
  end: ISODateString;
  allDay: boolean;
  location?: string;
  joinUrl?: string;
  organizer: Person;
  attendees: Person[];
  rsvp: Rsvp;
  addedToCalendar: boolean;
}

// ---------- Filters ----------
export interface DateRange { from?: ISODateString; to?: ISODateString }

export interface ThreadFilter {
  accountIds?: ID[];
  statuses?: ActionStatus[];
  types?: EmailType[];
  priorities?: PriorityLevel[];
  labelIds?: ID[];
  vipOnly?: boolean;
  unreadOnly?: boolean;
  hasAttachment?: boolean;
  dateRange?: DateRange;
  from?: string;              // "amazon"
  query?: string;             // free text
}

// ---------- Dashboard ----------
export interface DailyBriefing { generatedAt: ISODateString; headline: string; bullets: string[] }
export interface DailyStat { date: ISODateString; received: number; sent: number; avgResponseMinutes: number }

// ---------- Settings ----------
export interface Rule {
  id: ID;
  enabled: boolean;
  when: { field: "from" | "domain" | "subject"; op: "contains" | "equals"; value: string };
  then: { setType?: EmailType; setStatus?: ActionStatus; addLabelId?: ID; setPriority?: PriorityLevel };
}

export type AiFeature =
  | "autoCategorize" | "priorityScoring" | "summaries" | "smartReplies"
  | "followUpDetection" | "meetingExtraction" | "unsubscribeSuggestions" | "dailyBriefing";

export interface Settings {
  defaultFollowUpDays: number;
  ai: Record<AiFeature, boolean> & { replyTone: "concise" | "friendly" | "formal" };
  notifications: { needsReply: boolean; followUpDue: boolean; meetingChanges: boolean; dailyDigest: boolean };
  theme: "light" | "dark" | "system";
}
```

### Service layer (`services/`)

UI code only talks to these interfaces. `services/index.ts` exports the mock implementation today;
a real API client can implement the same interface later.

```ts
interface EmailService {
  getThreads(filter: ThreadFilter): Promise<Thread[]>;
  getThread(id: ID): Promise<Thread>;
  getCounts(filter?: Pick<ThreadFilter, "accountIds">): Promise<Counts>; // per status/type/label/account
  updateThreads(ids: ID[], patch: ThreadPatch): Promise<Thread[]>;      // done, snooze, recategorize, spam, read
  correctCategory(id: ID, correction: CategoryCorrection): Promise<void>;
  parseSearch(text: string): Promise<ThreadFilter>;                     // NL → chips
}
interface AccountService  { list(); connect(provider); reconnect(id); remove(id); sync(id) }
interface AiService       { briefing(); draftReply(threadId, tone); rewrite(text, mode); nudge(followUpId) }
interface CalendarService { getMeetings(range); addToCalendar(id); rsvp(id, value) }
interface FollowUpService { list(); move(id, status, order); create(threadId, days) }
interface StatsService    { weekly() }
interface SettingsService { get(); update(patch); categories(); rules() }
```

Mock implementations share `simulate()` → random latency (250–900 ms) and an optional failure
rate, toggled from a hidden dev menu, so loading and error states can be demoed.

### Mock data
- 2 accounts: Gmail personal (`coral`), Outlook work (`blue`); the Outlook account can be flipped
  to `disconnected` to demo the error banner.
- ~70 threads across both accounts, every status × type combination covered, 1–6 messages each,
  realistic senders (manager, teammates, clients, Amazon, airline, SaaS newsletters, recruiters).
- Meetings and events spread across the current week, plus one cancellation and one reschedule.
- All dates built from offsets (`daysAgo(2, "09:14")`, `inDays(1, "15:00")`) at call time.

---

## 4. Category system (one color + one icon, everywhere)

| Category | Kind | Color token | Icon |
| --- | --- | --- | --- |
| Needs Reply | status | rose | `Reply` |
| Waiting on Others | status | amber | `Hourglass` |
| Follow-up Due | status | orange | `AlarmClock` |
| Reminders | status | violet | `BellRing` |
| FYI | status | sky | `Info` |
| Done | status | emerald | `CircleCheck` |
| Meetings | type | blue | `CalendarClock` |
| Events | type | indigo | `Ticket` |
| Tasks & Requests | type | teal | `ListTodo` |
| Newsletters | type | cyan | `Newspaper` |
| Receipts & Invoices | type | lime | `Receipt` |
| Promotions | type | pink | `Tag` |
| Spam | type | zinc | `ShieldAlert` |

Statuses render as a **dot + label**; types render as an **icon chip**, so the two dimensions are
distinguishable even where hues are close. Each token has light and dark values checked for WCAG AA
text contrast. AI output always uses `Sparkles` + a violet-tinted surface; no category uses that
surface.

---

## 5. Folder structure

```
app/
  layout.tsx                 root html, fonts, <Providers>
  page.tsx                   onboarding/dashboard gate
  globals.css                tokens (light/dark, categories, accounts)
  onboarding/page.tsx
  (workspace)/
    layout.tsx               <AppShell>
    dashboard/page.tsx
    inbox/
      layout.tsx             sidebar + list (persists across thread changes)
      page.tsx               empty reading pane
      [threadId]/page.tsx    reading pane
    follow-ups/page.tsx
    calendar/page.tsx
    settings/
      layout.tsx
      page.tsx               → redirect to /settings/accounts
      [section]/page.tsx
components/
  ui/                        shadcn primitives
  common/  shell/  onboarding/  dashboard/  inbox/  thread/
  follow-ups/  calendar/  composer/  settings/
lib/
  config.ts                  app name, constants
  types/                     domain types (section 3)
  categories.ts              status/type → name, color, icon
  filters.ts                 pure filter + count logic, URL <-> filter
  nl-search.ts               mock natural-language parser
  shortcuts.ts               key map
  dates.ts                   relative date helpers
  utils.ts                   cn()
  mock/
    people.ts  accounts.ts  threads/(work.ts, personal.ts)  meetings.ts
    follow-ups.ts  stats.ts  build.ts (assembles seed at call time)
services/
  types.ts                   service interfaces
  mock/                      mock implementations + simulate()
  index.ts                   exports active implementation
stores/
  ui-store.ts                palette, composer, drawers, help
  inbox-store.ts             threads cache, selection, bulk select, undo stack
  account-store.ts           accounts (persisted)
  settings-store.ts          settings, categories, rules (persisted)
hooks/
  use-hotkeys.ts  use-now.ts  use-thread-filter.ts  use-media-query.ts
docs/
  ARCHITECTURE.md
```

---

## 6. Build order (one branch per step)

1. `chore/ui-foundation` — deps, shadcn init, tokens, theme, fonts, providers.
2. `feat/domain-types-and-categories` — `lib/types`, `lib/categories.ts`.
3. `feat/mock-data` — seed builders, relative dates.
4. `feat/service-layer` — interfaces + mock services + stores.
5. `feat/app-shell` — nav, top bar, responsive drawer.
6. `feat/inbox-*` — sidebar, list, filter bar, bulk actions, reading pane, detail, states.
7. `feat/dashboard-*` — briefing, stats, lists, timeline, chart.
8. Then Follow-ups, Calendar, Composer, Command palette + shortcuts, Settings, Onboarding.

A summary of what is built and what is mocked follows each screen.

---

## 7. Open questions

1. App name: keep the placeholder "Clearbox" or use another name?
2. Stack: OK to use Next.js App Router (already in the repo) instead of Vite + React Router?
3. Branch flow: should each step's branch be merged into `main` locally before the next starts
   (proposed), or should branches be stacked for you to open PRs?
