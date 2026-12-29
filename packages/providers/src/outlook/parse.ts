import { header, isAutomated, listUnsubscribe, stripAngles } from "../headers";
import type { Address, ProviderMessageMeta } from "../types";

/** Well-known folders Clearbox reads (design §4): where a message sits is its state. */
export type WellKnownFolder = "inbox" | "archive" | "junkemail" | "sentitems" | "deleteditems" | "drafts";
export const WELL_KNOWN_FOLDERS: readonly WellKnownFolder[] = ["inbox", "archive", "junkemail", "sentitems", "deleteditems", "drafts"];

interface GraphRecipient {
  emailAddress?: { name?: string | null; address?: string | null } | null;
}

/** The subset of a Graph message that Clearbox reads. */
export interface GraphMessage {
  "@odata.type"?: string;
  id: string;
  conversationId?: string;
  internetMessageId?: string | null;
  subject?: string | null;
  bodyPreview?: string | null;
  from?: GraphRecipient | null;
  toRecipients?: GraphRecipient[] | null;
  ccRecipients?: GraphRecipient[] | null;
  receivedDateTime?: string | null;
  sentDateTime?: string | null;
  parentFolderId?: string | null;
  categories?: string[] | null;
  isRead?: boolean;
  isDraft?: boolean;
  flag?: { flagStatus?: string } | null;
  inferenceClassification?: string | null;
  internetMessageHeaders?: { name: string; value: string }[] | null;
  attachments?: { name?: string | null; contentType?: string | null; size?: number | null; isInline?: boolean | null }[] | null;
}

/** What getThread selects: metadata, headers and attachment names; never the body. */
export const MESSAGE_SELECT = [
  "id",
  "conversationId",
  "internetMessageId",
  "subject",
  "bodyPreview",
  "from",
  "toRecipients",
  "ccRecipients",
  "receivedDateTime",
  "sentDateTime",
  "parentFolderId",
  "categories",
  "isRead",
  "isDraft",
  "flag",
  "inferenceClassification",
  "internetMessageHeaders",
].join(",");
export const ATTACHMENT_EXPAND = "attachments($select=name,contentType,size,isInline)";

function toAddress(r: GraphRecipient | null | undefined): Address | undefined {
  const email = r?.emailAddress?.address?.trim().toLowerCase();
  if (!email || !email.includes("@")) return undefined;
  const name = r?.emailAddress?.name?.trim();
  return name && name.toLowerCase() !== email ? { name, email } : { email };
}
const toAddresses = (list: GraphRecipient[] | null | undefined) =>
  (list ?? []).map(toAddress).filter((a): a is Address => Boolean(a));

const isCalendarFile = (a: { name?: string | null; contentType?: string | null }) =>
  a.contentType?.toLowerCase().startsWith("text/calendar") || /\.ics$/i.test(a.name ?? "");

/**
 * Turns a Graph message into ProviderMessageMeta. `folders` maps folder ids to the
 * well-known names; a message in any other folder is neither in the inbox nor spam.
 */
export function toMessageMeta(message: GraphMessage, folders: ReadonlyMap<string, WellKnownFolder>): ProviderMessageMeta {
  const folder = message.parentFolderId ? folders.get(message.parentFolderId) : undefined;
  const headers = message.internetMessageHeaders ?? undefined;
  const attachments = (message.attachments ?? []).filter((a) => !a.isInline && a.name);
  const sentAt = message.receivedDateTime ?? message.sentDateTime;
  const hint = message.inferenceClassification?.toLowerCase();
  return {
    providerMessageId: message.id,
    providerThreadId: message.conversationId ?? "",
    internetMessageId: stripAngles(message.internetMessageId ?? undefined),
    inReplyTo: stripAngles(header(headers, "In-Reply-To")),
    subject: message.subject ?? "",
    snippet: (message.bodyPreview ?? "").replace(/\s+/g, " ").trim(),
    from: toAddress(message.from) ?? { email: "unknown@invalid" },
    to: toAddresses(message.toRecipients),
    cc: toAddresses(message.ccRecipients),
    sentAt: new Date(sentAt ?? 0),
    sentByUser: folder === "sentitems",
    labels: [...(folder ? [folder] : []), ...(message.categories ?? [])],
    inInbox: folder === "inbox",
    isSpam: folder === "junkemail",
    isRead: message.isRead ?? true,
    isStarred: message.flag?.flagStatus === "flagged",
    attachments: attachments.map((a) => ({
      filename: a.name!,
      mimeType: a.contentType || "application/octet-stream",
      sizeBytes: a.size ?? 0,
    })),
    listUnsubscribe: listUnsubscribe(headers),
    listId: header(headers, "List-Id"),
    automated: isAutomated(headers),
    // Invitations arrive as eventMessage; .ics files sent as attachments count too.
    hasCalendarPart: message["@odata.type"] === "#microsoft.graph.eventMessage" || attachments.some(isCalendarFile),
    providerCategoryHint: hint === "focused" ? "focused" : hint === "other" ? "other" : undefined,
  };
}
