import type { StatsService } from "../types";
import { getDb } from "./db";
import { simulate } from "./simulate";

export const mockStatsService: StatsService = {
  getWeekly() {
    return simulate(() => getDb().stats);
  },
};
