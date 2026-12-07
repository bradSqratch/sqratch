// Checks a file's leading magic bytes against its declared image type, so a file
// that is not really a PNG, JPEG, or WebP cannot be uploaded by claiming one.

type Signature = (bytes: Uint8Array) => boolean;

const startsWith = (bytes: Uint8Array, expected: number[], offset = 0) =>
  expected.every((byte, index) => bytes[offset + index] === byte);

const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));

const SIGNATURES: Record<string, Signature> = {
  "image/png": (bytes) => startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  "image/jpeg": (bytes) => startsWith(bytes, [0xff, 0xd8, 0xff]),
  "image/webp": (bytes) => startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8),
};

/**
 * True only when the file's first bytes match the signature of `declaredType`.
 * `image/jpg` is treated as `image/jpeg`. Any other type returns false.
 */
export async function hasImageSignature(file: Blob, declaredType: string): Promise<boolean> {
  const canonical = declaredType === "image/jpg" ? "image/jpeg" : declaredType;
  const matches = SIGNATURES[canonical];
  if (!matches) return false;
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  return matches(bytes);
}
