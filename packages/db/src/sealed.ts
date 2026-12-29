import { decryptField, encryptField, fieldAad, type KeyRing } from "@clearbox/shared/crypto";

/**
 * Text taken from email that the AI pipeline and invitations store: the classification's
 * reason, action items, and a meeting's title, location and join link. Each is sealed with
 * the content key ring like subjects, with its row and column in the AAD.
 */

const seal = (keys: KeyRing, table: string, rowId: string, column: string, text: string) =>
  encryptField(keys, text, fieldAad(table, rowId, column));

const open = (keys: KeyRing, table: string, rowId: string, column: string, value: Buffer, keyVersion: number) =>
  decryptField(keys, { value, keyVersion }, fieldAad(table, rowId, column));

export function sealReason(keys: KeyRing, threadId: string, reason: string) {
  const s = seal(keys, "classifications", threadId, "reason_enc", reason);
  return { reasonEnc: s.value, contentKeyVersion: s.keyVersion };
}

export function openReason(keys: KeyRing, row: { threadId: string; reasonEnc: Buffer; contentKeyVersion: number }): string {
  return open(keys, "classifications", row.threadId, "reason_enc", row.reasonEnc, row.contentKeyVersion);
}

export function sealActionItem(keys: KeyRing, id: string, text: string) {
  const s = seal(keys, "action_items", id, "text_enc", text);
  return { textEnc: s.value, contentKeyVersion: s.keyVersion };
}

export function openActionItem(keys: KeyRing, row: { id: string; textEnc: Buffer; contentKeyVersion: number }): string {
  return open(keys, "action_items", row.id, "text_enc", row.textEnc, row.contentKeyVersion);
}

export interface MeetingText {
  title: string;
  location: string | null;
  joinUrl: string | null;
}

/** All three share one key version, so they are always sealed together. */
export function sealMeeting(keys: KeyRing, id: string, m: MeetingText) {
  const title = seal(keys, "meetings", id, "title_enc", m.title);
  return {
    titleEnc: title.value,
    locationEnc: m.location ? seal(keys, "meetings", id, "location_enc", m.location).value : null,
    joinUrlEnc: m.joinUrl ? seal(keys, "meetings", id, "join_url_enc", m.joinUrl).value : null,
    contentKeyVersion: title.keyVersion,
  };
}

export function openMeeting(
  keys: KeyRing,
  row: { id: string; titleEnc: Buffer; locationEnc: Buffer | null; joinUrlEnc: Buffer | null; contentKeyVersion: number },
): MeetingText {
  const v = row.contentKeyVersion;
  return {
    title: open(keys, "meetings", row.id, "title_enc", row.titleEnc, v),
    location: row.locationEnc ? open(keys, "meetings", row.id, "location_enc", row.locationEnc, v) : null,
    joinUrl: row.joinUrlEnc ? open(keys, "meetings", row.id, "join_url_enc", row.joinUrlEnc, v) : null,
  };
}
