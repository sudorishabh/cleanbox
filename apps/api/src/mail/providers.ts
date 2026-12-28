import { createGmailProvider, type MailProvider } from "@clearbox/providers";
import type { Provider } from "@clearbox/shared";
import type { Config } from "../config";

export type MailProviders = Partial<Record<Provider, MailProvider>>;

/** The mailbox providers with credentials configured. Outlook arrives in Milestone 6. */
export function createMailProviders(config: Config): MailProviders {
  return config.googleMail ? { gmail: createGmailProvider(config.googleMail) } : {};
}
