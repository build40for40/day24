export type IdPrefix = "pg" | "wk" | "it" | "st" | "in";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const LENGTH = 10;
const UNBIASED_LIMIT = 256 - (256 % ALPHABET.length);

/** `<prefix>_` and 10 random characters of [a-z0-9]. */
export function newId(prefix: IdPrefix): string {
  let suffix = "";
  while (suffix.length < LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(LENGTH * 2))) {
      if (byte < UNBIASED_LIMIT && suffix.length < LENGTH) suffix += ALPHABET[byte % ALPHABET.length];
    }
  }
  return `${prefix}_${suffix}`;
}
