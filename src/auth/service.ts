import type { AuthTokensDto, CreateApiToken, TokenScope } from '@myverse/contracts';
import { conflict, notFound, tooManyRequests, unauthorized } from '../errors.js';
import {
  buildOtpAuthUri,
  decryptSecret,
  encryptSecret,
  generateOpaqueToken,
  generateOtpCode,
  generateTotpSecret,
  hmacSha256Hex,
  safeEqualHex,
  signAccessJwt,
  verifyAccessJwt,
  verifyTotpCode,
} from './crypto.js';
import type { EmailSender } from './email.js';
import type { AuthRepository } from './repository.js';

export const API_TOKEN_PREFIX = 'mv_';
const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_ISSUE_WINDOW_MS = 15 * 60 * 1000;
const OTP_MAX_ISSUES_PER_WINDOW = 5;

export type AuthConfig = {
  ownerEmail: string;
  jwtAccessSecret: string;
  jwtRefreshSecret: string;
  otpHashSecret: string;
  totpEncryptionKey: string;
  now?: () => Date;
};

export type AuthenticatedPrincipal = {
  ownerId: string;
  authType: 'session' | 'api_token';
  sessionId?: string;
  tokenId?: string;
  scopes: TokenScope[];
};

const ALL_SCOPES: TokenScope[] = ['read', 'write', 'confirm', 'admin'];

export class AuthService {
  private readonly ownerEmail: string;
  private readonly now: () => Date;

  constructor(
    private readonly repo: AuthRepository,
    private readonly emailSender: EmailSender,
    private readonly config: AuthConfig
  ) {
    this.ownerEmail = config.ownerEmail.trim().toLowerCase();
    this.now = config.now ?? (() => new Date());
  }

  async requestOtp(rawEmail: string): Promise<{ message: string }> {
    const email = rawEmail.trim().toLowerCase();
    const generic = { message: 'If authorized, a sign-in code has been sent.' };

    if (email !== this.ownerEmail) {
      return generic;
    }

    const now = this.now();
    const since = new Date(now.getTime() - OTP_ISSUE_WINDOW_MS);
    const issuedCount = await this.repo.countRecentOtpChallenges(email, since);
    if (issuedCount >= OTP_MAX_ISSUES_PER_WINDOW) {
      throw tooManyRequests('Too many OTP requests, please wait before trying again');
    }

    const code = generateOtpCode();
    const codeHash = hmacSha256Hex(`${email}:${code}`, this.config.otpHashSecret);
    const expiresAt = new Date(now.getTime() + OTP_TTL_MS);

    await this.repo.createOtpChallenge({ email, codeHash, expiresAt });
    await this.emailSender.sendOtp(email, code, OTP_TTL_MS / 60_000);
    return generic;
  }

  async verifyOtp(rawEmail: string, code: string, deviceLabel?: string): Promise<AuthTokensDto> {
    const email = rawEmail.trim().toLowerCase();
    if (email !== this.ownerEmail) {
      throw unauthorized('Invalid or expired sign-in code');
    }

    const now = this.now();
    const challenge = await this.repo.findLatestOtpChallenge(email);
    if (!challenge || challenge.consumedAt !== null || challenge.expiresAt <= now) {
      throw unauthorized('Invalid or expired sign-in code');
    }

    if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
      throw tooManyRequests('Too many invalid OTP attempts; request a new code');
    }

    const expectedHash = hmacSha256Hex(`${email}:${code}`, this.config.otpHashSecret);
    if (!safeEqualHex(challenge.codeHash, expectedHash)) {
      const attempts = await this.repo.incrementOtpAttempts(challenge.id);
      if (attempts >= OTP_MAX_ATTEMPTS) {
        throw tooManyRequests('Too many invalid OTP attempts; request a new code');
      }
      throw unauthorized('Invalid or expired sign-in code');
    }

    const consumed = await this.repo.consumeOtpChallenge(challenge.id, now);
    if (!consumed) {
      throw unauthorized('Invalid or expired sign-in code');
    }

    const owner = await this.repo.findOwnerByEmail(email);
    if (!owner) {
      throw unauthorized('Owner account is not provisioned');
    }

    return this.issueSessionTokens(owner.id, deviceLabel, now);
  }

  async enrollTotp(ownerId: string): Promise<{ secret: string; otpauthUri: string }> {
    const owner = await this.repo.findOwnerById(ownerId);
    if (!owner) throw notFound('Owner not found');
    const secret = generateTotpSecret();
    const totpSecretEnc = encryptSecret(secret, this.config.totpEncryptionKey);
    await this.repo.updateOwnerTotp(owner.id, { totpSecretEnc, totpEnabled: false });
    return { secret, otpauthUri: buildOtpAuthUri(owner.email, secret) };
  }

  async confirmTotpEnrollment(ownerId: string, code: string): Promise<{ totpEnabled: true }> {
    const owner = await this.repo.findOwnerById(ownerId);
    if (!owner || !owner.totpSecretEnc) {
      throw conflict('TOTP enrollment has not been started');
    }
    const secret = decryptSecret(owner.totpSecretEnc, this.config.totpEncryptionKey);
    if (!verifyTotpCode(secret, code, this.now().getTime())) {
      throw unauthorized('Invalid authenticator code');
    }
    await this.repo.updateOwnerTotp(owner.id, { totpSecretEnc: owner.totpSecretEnc, totpEnabled: true });
    return { totpEnabled: true };
  }

  async verifyTotpLogin(code: string, deviceLabel?: string): Promise<AuthTokensDto> {
    const owner = await this.repo.findOwnerByEmail(this.ownerEmail);
    if (!owner || !owner.totpEnabled || !owner.totpSecretEnc) {
      throw unauthorized('TOTP authentication is not enabled');
    }
    const now = this.now();
    const secret = decryptSecret(owner.totpSecretEnc, this.config.totpEncryptionKey);
    if (!verifyTotpCode(secret, code, now.getTime())) {
      throw unauthorized('Invalid authenticator code');
    }
    return this.issueSessionTokens(owner.id, deviceLabel, now);
  }

  async refreshSession(rawRefreshToken: string): Promise<AuthTokensDto> {
    const now = this.now();
    const tokenHash = hmacSha256Hex(rawRefreshToken, this.config.jwtRefreshSecret);
    const session = await this.repo.findSessionByRefreshHash(tokenHash);
    if (!session || session.revokedAt !== null || session.expiresAt <= now) {
      throw unauthorized('Invalid or expired refresh session');
    }

    const nextRefreshToken = generateOpaqueToken('', 32);
    const nextRefreshHash = hmacSha256Hex(nextRefreshToken, this.config.jwtRefreshSecret);
    const nextExpiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_MS);

    await this.repo.rotateSessionRefreshHash(session.id, nextRefreshHash, nextExpiresAt, now);

    const accessToken = signAccessJwt(
      { ownerId: session.ownerId, sessionId: session.id },
      this.config.jwtAccessSecret,
      ACCESS_TOKEN_TTL_SECONDS,
      now.getTime()
    );

    return {
      accessToken,
      refreshToken: nextRefreshToken,
      expiresInSeconds: ACCESS_TOKEN_TTL_SECONDS,
    };
  }

  async listSessions(ownerId: string) {
    const sessions = await this.repo.listSessions(ownerId);
    return sessions.map((s) => ({
      id: s.id,
      deviceLabel: s.deviceLabel,
      expiresAt: s.expiresAt.toISOString(),
      revokedAt: s.revokedAt ? s.revokedAt.toISOString() : null,
      lastUsedAt: s.lastUsedAt.toISOString(),
      createdAt: s.createdAt.toISOString(),
    }));
  }

  async revokeSession(ownerId: string, sessionId: string): Promise<void> {
    const ok = await this.repo.revokeSession(ownerId, sessionId, this.now());
    if (!ok) {
      throw notFound('Active session not found');
    }
  }

  async createApiToken(ownerId: string, input: CreateApiToken) {
    const rawToken = generateOpaqueToken(API_TOKEN_PREFIX, 32);
    const tokenHash = hmacSha256Hex(rawToken, this.config.jwtRefreshSecret);
    const uniqueScopes = [...new Set(input.scopes)];
    const created = await this.repo.createApiToken({
      ownerId,
      name: input.name,
      tokenHash,
      scopes: uniqueScopes,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
    });

    return {
      token: rawToken, // Returned once only; never persisted or shown again.
      metadata: {
        id: created.id,
        name: created.name,
        scopes: created.scopes,
        expiresAt: created.expiresAt ? created.expiresAt.toISOString() : null,
        revokedAt: created.revokedAt ? created.revokedAt.toISOString() : null,
        lastUsedAt: created.lastUsedAt ? created.lastUsedAt.toISOString() : null,
        createdAt: created.createdAt.toISOString(),
      },
    };
  }

  async listApiTokens(ownerId: string) {
    const tokens = await this.repo.listApiTokens(ownerId);
    return tokens.map((t) => ({
      id: t.id,
      name: t.name,
      scopes: t.scopes,
      expiresAt: t.expiresAt ? t.expiresAt.toISOString() : null,
      revokedAt: t.revokedAt ? t.revokedAt.toISOString() : null,
      lastUsedAt: t.lastUsedAt ? t.lastUsedAt.toISOString() : null,
      createdAt: t.createdAt.toISOString(),
    }));
  }

  async revokeApiToken(ownerId: string, tokenId: string): Promise<void> {
    const ok = await this.repo.revokeApiToken(ownerId, tokenId, this.now());
    if (!ok) {
      throw notFound('Active API token not found');
    }
  }

  async authenticateBearer(headerValue?: string): Promise<AuthenticatedPrincipal> {
    if (!headerValue || !headerValue.startsWith('Bearer ')) {
      throw unauthorized('Missing Bearer token');
    }
    const raw = headerValue.slice('Bearer '.length).trim();
    if (!raw) throw unauthorized('Missing Bearer token');

    const now = this.now();

    if (raw.startsWith(API_TOKEN_PREFIX)) {
      const tokenHash = hmacSha256Hex(raw, this.config.jwtRefreshSecret);
      const token = await this.repo.findApiTokenByHash(tokenHash);
      if (
        !token ||
        token.revokedAt !== null ||
        (token.expiresAt !== null && token.expiresAt <= now)
      ) {
        throw unauthorized('Invalid, expired, or revoked API token');
      }
      await this.repo.touchApiToken(token.id, now);
      return {
        ownerId: token.ownerId,
        authType: 'api_token',
        tokenId: token.id,
        scopes: token.scopes as TokenScope[],
      };
    }

    const payload = verifyAccessJwt(raw, this.config.jwtAccessSecret, now.getTime());
    if (!payload) {
      throw unauthorized('Invalid or expired access token');
    }
    const session = await this.repo.findSessionById(payload.sid);
    if (!session || session.ownerId !== payload.sub || session.revokedAt !== null || session.expiresAt <= now) {
      throw unauthorized('Session has been revoked or expired');
    }
    return {
      ownerId: payload.sub,
      authType: 'session',
      sessionId: session.id,
      scopes: ALL_SCOPES,
    };
  }

  private async issueSessionTokens(
    ownerId: string,
    deviceLabel: string | undefined,
    now: Date
  ): Promise<AuthTokensDto> {
    const refreshToken = generateOpaqueToken('', 32);
    const refreshTokenHash = hmacSha256Hex(refreshToken, this.config.jwtRefreshSecret);
    const expiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_MS);

    const session = await this.repo.createSession({
      ownerId,
      refreshTokenHash,
      deviceLabel,
      expiresAt,
    });

    const accessToken = signAccessJwt(
      { ownerId, sessionId: session.id },
      this.config.jwtAccessSecret,
      ACCESS_TOKEN_TTL_SECONDS,
      now.getTime()
    );

    return {
      accessToken,
      refreshToken,
      expiresInSeconds: ACCESS_TOKEN_TTL_SECONDS,
    };
  }
}
