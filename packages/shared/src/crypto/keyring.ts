const KEY_BYTES = 32;

export interface KeyRing {
  /** Version used for every new encryption. */
  readonly activeVersion: number;
  /** Returns the key for a version, or throws if that version is unknown. */
  key(version: number): Buffer;
}

/**
 * Parses a versioned key list such as "1:base64key,2:base64key".
 * Every key must decode to exactly 32 bytes (AES-256). Old versions stay listed
 * so rows written with them can still be read during a rotation.
 */
export function parseKeyRing(spec: string, activeVersion: number, name = "key ring"): KeyRing {
  const keys = new Map<number, Buffer>();
  for (const entry of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
    const sep = entry.indexOf(":");
    if (sep <= 0) throw new Error(`${name}: each entry must look like "version:base64key"`);
    const version = Number(entry.slice(0, sep));
    if (!Number.isInteger(version) || version < 1 || version > 32767) {
      throw new Error(`${name}: versions must be integers from 1 to 32767`);
    }
    if (keys.has(version)) throw new Error(`${name}: version ${version} is listed twice`);
    const key = Buffer.from(entry.slice(sep + 1), "base64");
    if (key.length !== KEY_BYTES) {
      throw new Error(`${name}: version ${version} must decode to ${KEY_BYTES} bytes`);
    }
    keys.set(version, key);
  }
  if (!keys.has(activeVersion)) {
    throw new Error(`${name}: the active version ${activeVersion} is not in the list`);
  }
  return {
    activeVersion,
    key(version) {
      const key = keys.get(version);
      if (!key) throw new Error(`${name}: unknown key version ${version}`);
      return key;
    },
  };
}
