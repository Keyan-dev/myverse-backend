import { createHash, createHmac } from 'node:crypto';

export type PresignedUrlResult = {
  url: string;
  expiresInSeconds: number;
};

export interface S3Presigner {
  presignPutObject(input: {
    key: string;
    contentType: string;
    expiresInSeconds?: number;
  }): Promise<PresignedUrlResult>;
  presignGetObject(input: {
    key: string;
    downloadFilename?: string;
    expiresInSeconds?: number;
  }): Promise<PresignedUrlResult>;
}

export type SigV4S3Config = {
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  now?: () => Date;
};

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeS3Path(key: string): string {
  return key
    .split('/')
    .map((segment) => encodeRfc3986(segment))
    .join('/');
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac('sha256', key).update(value).digest();
}

function formatAmzDates(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

export function sanitizeFilename(raw: string): string {
  const base = raw.split(/[/\\]/).pop() ?? 'file';
  const cleaned = base
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/\.{2,}/g, '.');
  return cleaned.slice(0, 120) || 'document';
}

/**
 * Lightweight AWS SigV4 query-string presigner using built-in node:crypto (zero SDK bloat).
 */
export function createSigV4S3Presigner(config: SigV4S3Config): S3Presigner {
  const nowFn = config.now ?? (() => new Date());
  const host = `${config.bucket}.s3.${config.region}.amazonaws.com`;

  function signUrl(
    method: 'GET' | 'PUT',
    key: string,
    expiresInSeconds: number,
    extraQuery: Record<string, string> = {},
    signedHeadersMap: Record<string, string> = {}
  ): PresignedUrlResult {
    const { amzDate, dateStamp } = formatAmzDates(nowFn());
    const scope = `${dateStamp}/${config.region}/s3/aws4_request`;

    const headers: Record<string, string> = { host };
    for (const [k, v] of Object.entries(signedHeadersMap)) {
      headers[k.toLowerCase()] = v.trim();
    }
    const sortedHeaderNames = Object.keys(headers).sort();
    const canonicalHeaders = sortedHeaderNames.map((k) => `${k}:${headers[k]}\n`).join('');
    const signedHeadersStr = sortedHeaderNames.join(';');

    const query: Record<string, string> = {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${config.accessKeyId}/${scope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(expiresInSeconds),
      'X-Amz-SignedHeaders': signedHeadersStr,
      ...extraQuery,
    };

    const canonicalQuery = Object.keys(query)
      .sort()
      .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(query[k])}`)
      .join('&');

    const canonicalUri = `/${encodeS3Path(key)}`;
    const canonicalRequest = [
      method,
      canonicalUri,
      canonicalQuery,
      canonicalHeaders,
      signedHeadersStr,
      'UNSIGNED-PAYLOAD',
    ].join('\n');

    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const kDate = hmac(`AWS4${config.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, config.region);
    const kService = hmac(kRegion, 's3');
    const kSigning = hmac(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');

    return {
      url: `https://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`,
      expiresInSeconds,
    };
  }

  return {
    async presignPutObject({ key, contentType, expiresInSeconds = 300 }) {
      return signUrl('PUT', key, expiresInSeconds, {}, { 'content-type': contentType });
    },
    async presignGetObject({ key, downloadFilename, expiresInSeconds = 300 }) {
      const extra: Record<string, string> = {};
      if (downloadFilename) {
        extra['response-content-disposition'] = `attachment; filename="${sanitizeFilename(downloadFilename)}"`;
      }
      return signUrl('GET', key, expiresInSeconds, extra);
    },
  };
}
