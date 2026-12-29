import type { StatsService } from "../types";

/**
 * Features that still run on sample data in the demo. With real mail they stay empty
 * until their milestone, rather than showing made-up content about threads that don't exist.
 */
export const laterStatsService: StatsService = {
  getWeekly: async () => [],
};
