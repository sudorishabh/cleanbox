import { API_URL } from "@/lib/env";
import type { DataService } from "../types";
import { apiFetch, setCsrfToken } from "./client";

/** Data export and account deletion (Milestone 8). */
export const apiDataService: DataService = {
  async startExport() {
    const { id } = await apiFetch<{ id: string }>("/me/export", { method: "POST" });
    return id;
  },
  async exportState(id) {
    const { state } = await apiFetch<{ state: "pending" | "ready" | "failed" }>(`/me/export/${id}`);
    return state;
  },
  exportFileUrl(id) {
    return `${API_URL}/v1/me/export/${id}/file`;
  },
  async deleteAccount() {
    await apiFetch<void>("/me", { method: "DELETE", body: JSON.stringify({ confirm: true }) });
    setCsrfToken(null);
  },
};
