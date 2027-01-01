import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateOtpCode(): string {
  return randomInt(100000, 1000000).toString();
}

export function generateOpaqueToken(prefix = '', bytes = 32): string {
  const token = randomBytes(bytes).toString('base64url');
  return prefix ? `${prefix}${token}` : token;
}

export function hmacSha256Hex(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value).digest('hex');
}

export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

export type AccessJwtPayload = {
  sub: string;
  sid: string;
  iss: 'myverse';
  iat: number;
  exp: number;
};

function base64UrlEncodeJson(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

export function signAccessJwt(
  input: { ownerId: string; sessionId: string },
  secret: string,
  ttlSeconds = 900,
  nowMs = Date.now()
): string {
  const header = base64UrlEncodeJson({ alg: 'HS256', typ: 'JWT' });
  const iat = Math.floor(nowMs / 1000);
  const payload = base64UrlEncodeJson({
    sub: input.ownerId,
    sid: input.sessionId,
    iss: 'myverse',
    iat,
    exp: iat + ttlSeconds,
  } satisfies AccessJwtPayload);
  const data = `${header}.${payload}`;
  const sig = createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyAccessJwt(
  token: string,
  secret: string,
  nowMs = Date.now()
): AccessJwtPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;

  try {
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
    };
    if (header.alg !== 'HS256') return null;

    const data = `${headerB64}.${payloadB64}`;
    const expected = createHmac('sha256', secret).update(data).digest('base64url');
    const actualBuf = Buffer.from(sigB64);
    const expectedBuf = Buffer.from(expected);
    if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
      return null;
    }

    const payload = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as Partial<AccessJwtPayload>;
    const nowSec = Math.floor(nowMs / 1000);
    if (
      payload.iss !== 'myverse' ||
      typeof payload.sub !== 'string' ||
      typeof payload.sid !== 'string' ||
      typeof payload.exp !== 'number' ||
      typeof payload.iat !== 'number' ||
      payload.exp <= nowSec
    ) {
      return null;
    }

    return payload as AccessJwtPayload;
  } catch {
    return null;
  }
}

function normalizeKey(secretOrHexKey: string): Buffer {
  if (/^[0-9a-fA-F]{64}$/.test(secretOrHexKey)) {
    return Buffer.from(secretOrHexKey, 'hex');
  }
  return createHmac('sha256', 'myverse-totp-key').update(secretOrHexKey).digest();
}

export function encryptSecret(plaintext: string, keyMaterial: string): string {
  const key = normalizeKey(keyMaterial);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptSecret(encoded: string, keyMaterial: string): string {
  const [ivB64, tagB64, dataB64] = encoded.split('.');
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error('Malformed encrypted secret');
  }
  const key = normalizeKey(keyMaterial);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64url')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function base32Decode(input: string): Buffer {
  const cleaned = input.replace(/=+$/, '').toUpperCase().replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) {
      throw new Error('Invalid base32 character');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(bytes = 20): string {
  return base32Encode(randomBytes(bytes));
}

export function buildOtpAuthUri(email: string, secret: string, issuer = 'MyVerse'): string {
  const label = encodeURIComponent(`${issuer}:${email}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

export function computeTotpAt(secret: string, counter: number): string {
  const key = base32Decode(secret);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', key).update(counterBuf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const codeInt =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return (codeInt % 1_000_000).toString().padStart(6, '0');
}

export function verifyTotpCode(
  secret: string,
  code: string,
  nowMs = Date.now(),
  windowSteps = 1
): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  const step = Math.floor(nowMs / 1000 / 30);
  const codeBuf = Buffer.from(code);
  for (let delta = -windowSteps; delta <= windowSteps; delta += 1) {
    const candidate = Buffer.from(computeTotpAt(secret, step + delta));
    if (timingSafeEqual(candidate, codeBuf)) return true;
  }
  return false;
}
