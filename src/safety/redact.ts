import { serializeJsonSafe } from '../utils/money.js';

const SENSITIVE_KEY_RE =
  /(secret|password|passwd|token|otp|hash|authorization|apikey|api_key|accesskey|access_key|privatekey|private_key)/i;

/**
 * Recursively converts BigInts/Dates to JSON-safe values and redacts any field whose key
 * indicates credentials, tokens, hashes, or secrets.
 */
export function redactForAudit(value: unknown): unknown {
  const safe = serializeJsonSafe(value);
  return redactRecursive(safe);
}

function redactRecursive(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redactRecursive(item));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactRecursive(entry);
      }
    }
    return out;
  }
  return value;
}
