/// <reference lib="es2026.typedarrays" />

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof bytes.toBase64 === "function") {
    return bytes.toBase64();
  }
  // Keep each non-final chunk on a three-byte boundary so only the last
  // chunk can add padding. Avoid spreading a whole attachment onto the stack.
  const chunks: string[] = [];
  const stride = 3 * 8192;
  for (let i = 0; i < bytes.length; i += stride) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + stride))));
  }
  return chunks.join("");
}

export function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  if (typeof Uint8Array.fromBase64 === "function") {
    return Uint8Array.fromBase64(value);
  }
  // A missing typed-array codec must not turn a restored PDF into a missing file.
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
