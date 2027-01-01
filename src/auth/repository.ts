import type { PrismaClient } from '@prisma/client';

export type OwnerRecord = {
  id: string;
  email: string;
  displayName: string;
  defaultCurrency: string;
  timezone: string;
  totpSecretEnc: string | null;
  totpEnabled: boolean;
};

export type OtpChallengeRecord = {
  id: string;
  email: string;
  codeHash: string;
  attempts: number;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
};

export type SessionRecord = {
  id: string;
  ownerId: string;
  refreshTokenHash: string;
  deviceLabel: string | null;
  expiresAt: Date;
  revokedAt: Date | null;
  lastUsedAt: Date;
  createdAt: Date;
};

export type ApiTokenRecord = {
  id: string;
  ownerId: string;
  name: string;
  tokenHash: string;
  scopes: string[];
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
};

export interface AuthRepository {
  findOwnerByEmail(email: string): Promise<OwnerRecord | null>;
  findOwnerById(id: string): Promise<OwnerRecord | null>;
  updateOwnerTotp(ownerId: string, data: { totpSecretEnc: string | null; totpEnabled: boolean }): Promise<void>;

  countRecentOtpChallenges(email: string, since: Date): Promise<number>;
  createOtpChallenge(data: { email: string; codeHash: string; expiresAt: Date }): Promise<OtpChallengeRecord>;
  findLatestOtpChallenge(email: string): Promise<OtpChallengeRecord | null>;
  incrementOtpAttempts(id: string): Promise<number>;
  consumeOtpChallenge(id: string, consumedAt: Date): Promise<boolean>;

  createSession(data: {
    ownerId: string;
    refreshTokenHash: string;
    deviceLabel?: string | null;
    expiresAt: Date;
  }): Promise<SessionRecord>;
  findSessionById(id: string): Promise<SessionRecord | null>;
  findSessionByRefreshHash(refreshTokenHash: string): Promise<SessionRecord | null>;
  rotateSessionRefreshHash(id: string, nextHash: string, nextExpiresAt: Date, now: Date): Promise<void>;
  listSessions(ownerId: string): Promise<SessionRecord[]>;
  revokeSession(ownerId: string, id: string, revokedAt: Date): Promise<boolean>;

  createApiToken(data: {
    ownerId: string;
    name: string;
    tokenHash: string;
    scopes: string[];
    expiresAt?: Date | null;
  }): Promise<ApiTokenRecord>;
  findApiTokenByHash(tokenHash: string): Promise<ApiTokenRecord | null>;
  touchApiToken(id: string, now: Date): Promise<void>;
  listApiTokens(ownerId: string): Promise<ApiTokenRecord[]>;
  revokeApiToken(ownerId: string, id: string, revokedAt: Date): Promise<boolean>;
}

export function createPrismaAuthRepository(prisma: PrismaClient): AuthRepository {
  return {
    findOwnerByEmail: (email) => prisma.ownerUser.findUnique({ where: { email } }),
    findOwnerById: (id) => prisma.ownerUser.findUnique({ where: { id } }),
    async updateOwnerTotp(ownerId, data) {
      await prisma.ownerUser.update({ where: { id: ownerId }, data });
    },

    countRecentOtpChallenges: (email, since) =>
      prisma.otpChallenge.count({ where: { email, createdAt: { gte: since } } }),
    createOtpChallenge: (data) => prisma.otpChallenge.create({ data }),
    findLatestOtpChallenge: (email) =>
      prisma.otpChallenge.findFirst({
        where: { email },
        orderBy: { createdAt: 'desc' },
      }),
    async incrementOtpAttempts(id) {
      const updated = await prisma.otpChallenge.update({
        where: { id },
        data: { attempts: { increment: 1 } },
        select: { attempts: true },
      });
      return updated.attempts;
    },
    async consumeOtpChallenge(id, consumedAt) {
      const updated = await prisma.otpChallenge.updateMany({
        where: { id, consumedAt: null },
        data: { consumedAt },
      });
      return updated.count === 1;
    },

    createSession: (data) =>
      prisma.session.create({
        data: {
          ownerId: data.ownerId,
          refreshTokenHash: data.refreshTokenHash,
          deviceLabel: data.deviceLabel ?? null,
          expiresAt: data.expiresAt,
        },
      }),
    findSessionById: (id) => prisma.session.findUnique({ where: { id } }),
    findSessionByRefreshHash: (refreshTokenHash) =>
      prisma.session.findUnique({ where: { refreshTokenHash } }),
    async rotateSessionRefreshHash(id, nextHash, nextExpiresAt, now) {
      await prisma.session.update({
        where: { id },
        data: { refreshTokenHash: nextHash, expiresAt: nextExpiresAt, lastUsedAt: now },
      });
    },
    listSessions: (ownerId) =>
      prisma.session.findMany({
        where: { ownerId },
        orderBy: { createdAt: 'desc' },
      }),
    async revokeSession(ownerId, id, revokedAt) {
      const updated = await prisma.session.updateMany({
        where: { id, ownerId, revokedAt: null },
        data: { revokedAt },
      });
      return updated.count === 1;
    },

    createApiToken: (data) =>
      prisma.apiToken.create({
        data: {
          ownerId: data.ownerId,
          name: data.name,
          tokenHash: data.tokenHash,
          scopes: data.scopes,
          expiresAt: data.expiresAt ?? null,
        },
      }),
    findApiTokenByHash: (tokenHash) => prisma.apiToken.findUnique({ where: { tokenHash } }),
    async touchApiToken(id, now) {
      await prisma.apiToken.update({ where: { id }, data: { lastUsedAt: now } });
    },
    listApiTokens: (ownerId) =>
      prisma.apiToken.findMany({
        where: { ownerId },
        orderBy: { createdAt: 'desc' },
      }),
    async revokeApiToken(ownerId, id, revokedAt) {
      const updated = await prisma.apiToken.updateMany({
        where: { id, ownerId, revokedAt: null },
        data: { revokedAt },
      });
      return updated.count === 1;
    },
  };
}
