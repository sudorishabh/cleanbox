/**
 * The active service implementations. Swap these exports for real API
 * clients in Phase 2; the UI only imports from this file.
 */
export { mockAccountService as accountService, mockDevTools as devTools } from "./mock/account-service";
export { mockAiService as aiService } from "./mock/ai-service";
export { mockCalendarService as calendarService } from "./mock/calendar-service";
export { mockEmailService as emailService } from "./mock/email-service";
export { mockFollowUpService as followUpService } from "./mock/follow-up-service";
export { mockSettingsService as settingsService, DEFAULT_SETTINGS } from "./mock/settings-service";
export { mockStatsService as statsService } from "./mock/stats-service";
export { ServiceError, mockConfig } from "./mock/simulate";
export type * from "./types";
