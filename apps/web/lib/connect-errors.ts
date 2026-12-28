/** What went wrong when the provider's consent screen sent the browser back with `?connect_error=`. */
const MESSAGES: Record<string, string> = {
  access_denied: "Nothing was connected, because access wasn't allowed.",
  missing_scope:
    "Clearbox needs permission to read and organize your mail. Connect again and leave every box ticked on the consent screen.",
  wrong_account: "That's a different account. Sign in with the account you're reconnecting.",
  state_expired: "The connection took too long. Start again.",
  state_mismatch: "The connection was started in another window. Start again here.",
  session_changed: "You were signed out while connecting. Sign in and start again.",
  provider_not_configured: "Connecting this kind of account isn't set up on this server yet.",
};

export function connectErrorMessage(code: string): string {
  return MESSAGES[code] ?? "The account couldn't be connected. Try again.";
}
