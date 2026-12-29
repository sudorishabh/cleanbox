/**
 * The active service implementations; the UI only imports from this file.
 * NEXT_PUBLIC_USE_MOCK picks the mock or the real API. Services move to the API one
 * milestone at a time: sign-in from Milestone 1, accounts and mail from Milestone 2,
 * sending, live updates and Send later notices from Milestone 3.
 * Features whose milestone hasn't come stay empty with real mail (api/later-services).
 */
import { USE_MOCK } from "@/lib/env";
import { apiAccountService } from "./api/account-service";
import { apiActivityService } from "./api/activity-service";
import { apiLiveService } from "./api/live-service";
import { apiAuthService } from "./api/auth-service";
import { apiEmailService } from "./api/email-service";
import { laterAiService, laterCalendarService, laterFollowUpService, laterStatsService } from "./api/later-services";
import { mockAccountService } from "./mock/account-service";
import { mockActivityService, mockLiveService } from "./mock/activity-service";
import { mockAiService } from "./mock/ai-service";
import { mockAuthService } from "./mock/auth-service";
import { mockCalendarService } from "./mock/calendar-service";
import { mockEmailService } from "./mock/email-service";
import { mockFollowUpService } from "./mock/follow-up-service";
import { mockStatsService } from "./mock/stats-service";

export const authService = USE_MOCK ? mockAuthService : apiAuthService;
export const accountService = USE_MOCK ? mockAccountService : apiAccountService;
export const emailService = USE_MOCK ? mockEmailService : apiEmailService;
export const aiService = USE_MOCK ? mockAiService : laterAiService;
export const calendarService = USE_MOCK ? mockCalendarService : laterCalendarService;
export const followUpService = USE_MOCK ? mockFollowUpService : laterFollowUpService;
export const statsService = USE_MOCK ? mockStatsService : laterStatsService;
export const activityService = USE_MOCK ? mockActivityService : apiActivityService;
export const liveService = USE_MOCK ? mockLiveService : apiLiveService;

/** True when the mail is sample data: the workspace shows the "Demo data" banner. */
export const SAMPLE_MAIL: boolean = USE_MOCK;
/** AI features (briefing, summaries, smart replies) are live; with real mail they arrive in Milestones 4 and 5. */
export const AI_LIVE: boolean = USE_MOCK;
/** "Remind me if no reply" works; with real mail, follow-up timers arrive in Milestone 7. */
export const FOLLOW_UPS_LIVE: boolean = USE_MOCK;

// Settings stay in the browser until they move to the server.
export { mockSettingsService as settingsService, DEFAULT_SETTINGS } from "./mock/settings-service";
/** Demo-only helpers (simulate a sign-out, reset sample data). Hidden with real mail. */
export { mockDevTools as devTools } from "./mock/account-service";
export { ServiceError, mockConfig } from "./mock/simulate";
export type * from "./types";
