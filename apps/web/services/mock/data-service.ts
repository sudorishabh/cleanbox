import type { DataService } from "../types";
import { ServiceError } from "./simulate";

/** The demo's data is sample mail in this browser; Settings → Demo data resets it instead. */
const demoOnly = () => Promise.reject(new ServiceError("This works with real mail, not the demo."));

export const mockDataService: DataService = {
  startExport: demoOnly,
  exportState: demoOnly,
  exportFileUrl: () => "",
  deleteAccount: demoOnly,
};
