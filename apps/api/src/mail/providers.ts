import { createGmailProvider, createOutlookProvider, type MailProvider } from "@clearbox/providers";
import type { Provider } from "@clearbox/shared";
import type { Config } from "../config";

export type MailProviders = Partial<Record<Provider, MailProvider>>;

/**
 * The mailbox providers with credentials configured. Outlook uses the same Entra app as
 * Microsoft sign-in (design §4); Gmail has a client of its own.
 */
export function createMailProviders(config: Config): MailProviders {
  return {
    ...(config.googleMail ? { gmail: createGmailProvider(config.googleMail) } : {}),
    ...(config.microsoft ? { outlook: createOutlookProvider(config.microsoft) } : {}),
  };
}
