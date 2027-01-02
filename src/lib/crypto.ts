import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** AES-256-GCM. Output: base64(iv | tag | ciphertext). `keyB64` is 32 bytes, base64. */
export function encrypt(plain: string, keyB64: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", Buffer.from(keyB64, "base64"), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}

export function decrypt(sealed: string, keyB64: string): string {
  const raw = Buffer.from(sealed, "base64");
  const d = createDecipheriv("aes-256-gcm", Buffer.from(keyB64, "base64"), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}

export function hmacSha256(payload: string, key: string | Buffer): Buffer {
  return createHmac("sha256", key).update(payload, "utf8").digest();
}

/** Constant-time compare of a base64 signature. */
export function signatureMatches(expected: Buffer, givenB64: string): boolean {
  const given = Buffer.from(givenB64, "base64");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
