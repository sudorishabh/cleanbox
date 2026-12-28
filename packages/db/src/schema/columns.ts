import { customType, timestamp, uuid } from "drizzle-orm/pg-core";
import { v7 as uuidv7 } from "uuid";

/** Postgres bytea as a Node Buffer. Used for hashes and ciphertext. */
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

/** Case-insensitive text, for email addresses. Needs the citext extension (first migration). */
export const citext = customType<{ data: string }>({
  dataType: () => "citext",
});

/** uuid v7 primary key, generated in the app so ids sort by creation time. */
export const id = () =>
  uuid("id")
    .primaryKey()
    .$defaultFn(() => uuidv7());

export const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const createdAt = () => tstz("created_at").notNull().defaultNow();
