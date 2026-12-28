/**
 * The active service implementations; the UI only imports from this file.
 * NEXT_PUBLIC_USE_MOCK picks the mock or the real API. Services move to the API one
 * milestone at a time: sign-in is real from Milestone 1, mail from Milestone 2.
 */
import { USE_MOCK } from "@/lib/env";
import { apiAuthService } from "./api/auth-service";
import { mockAuthService } from "./mock/auth-service";

export const authService = USE_MOCK ? mockAuthService : apiAuthService;

/**
 * True while the mail below is sample data, in either mode. The workspace shows a
 * "Demo data" banner until Milestone 2 moves the email services to the API.
 */
export const SAMPLE_MAIL: boolean = true;
export { mockAccountService as accountService, mockDevTools as devTools } from "./mock/account-service";
export { mockAiService as aiService } from "./mock/ai-service";
export { mockCalendarService as calendarService } from "./mock/calendar-service";
export { mockEmailService as emailService } from "./mock/email-service";
export { mockFollowUpService as followUpService } from "./mock/follow-up-service";
export { mockSettingsService as settingsService, DEFAULT_SETTINGS } from "./mock/settings-service";
export { mockStatsService as statsService } from "./mock/stats-service";
export { ServiceError, mockConfig } from "./mock/simulate";
export type * from "./types";
