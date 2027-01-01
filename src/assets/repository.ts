import type { Prisma, PrismaClient } from '@prisma/client';

export type AssetRecord = {
  id: string;
  ownerId: string;
  name: string;
  category: string;
  purchaseDate: Date | null;
  purchaseCostMinor: bigint | null;
  currency: string;
  identifier: string | null;
  metadata: unknown | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type MaintenanceLogRecord = {
  id: string;
  ownerId: string;
  assetId: string;
  title: string;
  costMinor: bigint | null;
  currency: string;
  servicedAt: Date;
  notes: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type InsurancePolicyRecord = {
  id: string;
  ownerId: string;
  title: string;
  policyType: string;
  insurer: string;
  policyNumber: string | null;
  coverageMinor: bigint | null;
  premiumMinor: bigint | null;
  currency: string;
  startDate: Date | null;
  renewalDate: Date;
  assetId: string | null;
  metadata: unknown | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export interface AssetsRepository {
  createAsset(data: {
    ownerId: string;
    name: string;
    category: string;
    purchaseDate?: Date | null;
    purchaseCostMinor?: bigint | null;
    currency: string;
    identifier?: string | null;
    metadata?: unknown | null;
  }): Promise<AssetRecord>;
  findAssetById(ownerId: string, id: string): Promise<AssetRecord | null>;
  updateAsset(
    ownerId: string,
    id: string,
    data: Partial<{
      name: string;
      category: string;
      purchaseDate: Date | null;
      purchaseCostMinor: bigint | null;
      currency: string;
      identifier: string | null;
      metadata: unknown | null;
      archivedAt: Date | null;
    }>
  ): Promise<AssetRecord>;
  listAssets(ownerId: string, includeArchived?: boolean): Promise<AssetRecord[]>;

  createMaintenanceLog(data: {
    ownerId: string;
    assetId: string;
    title: string;
    costMinor?: bigint | null;
    currency: string;
    servicedAt: Date;
    notes?: string | null;
  }): Promise<MaintenanceLogRecord>;
  listMaintenanceLogs(ownerId: string, assetId: string): Promise<MaintenanceLogRecord[]>;

  createInsurancePolicy(data: {
    ownerId: string;
    title: string;
    policyType: string;
    insurer: string;
    policyNumber?: string | null;
    coverageMinor?: bigint | null;
    premiumMinor?: bigint | null;
    currency: string;
    startDate?: Date | null;
    renewalDate: Date;
    assetId?: string | null;
    metadata?: unknown | null;
  }): Promise<InsurancePolicyRecord>;
  findInsurancePolicyById(ownerId: string, id: string): Promise<InsurancePolicyRecord | null>;
  updateInsurancePolicy(
    ownerId: string,
    id: string,
    data: Partial<{
      title: string;
      policyType: string;
      insurer: string;
      policyNumber: string | null;
      coverageMinor: bigint | null;
      premiumMinor: bigint | null;
      currency: string;
      startDate: Date | null;
      renewalDate: Date;
      assetId: string | null;
      metadata: unknown | null;
      archivedAt: Date | null;
    }>
  ): Promise<InsurancePolicyRecord>;
  listInsurancePolicies(ownerId: string, includeArchived?: boolean): Promise<InsurancePolicyRecord[]>;
}

export function createPrismaAssetsRepository(prisma: PrismaClient): AssetsRepository {
  return {
    createAsset: (data) =>
      prisma.asset.create({
        data: {
          ownerId: data.ownerId,
          name: data.name,
          category: data.category,
          purchaseDate: data.purchaseDate ?? null,
          purchaseCostMinor: data.purchaseCostMinor ?? null,
          currency: data.currency,
          identifier: data.identifier ?? null,
          metadata: (data.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      }),
    findAssetById: (ownerId, id) => prisma.asset.findFirst({ where: { id, ownerId } }),
    updateAsset: (_ownerId, id, data) => {
      const { metadata, ...rest } = data;
      return prisma.asset.update({
        where: { id },
        data: {
          ...rest,
          ...(metadata !== undefined
            ? { metadata: (metadata ?? undefined) as Prisma.InputJsonValue | undefined }
            : {}),
        },
      });
    },
    listAssets: (ownerId, includeArchived = false) =>
      prisma.asset.findMany({
        where: { ownerId, ...(includeArchived ? {} : { archivedAt: null }) },
        orderBy: { name: 'asc' },
      }),

    createMaintenanceLog: (data) =>
      prisma.maintenanceLog.create({
        data: {
          ownerId: data.ownerId,
          assetId: data.assetId,
          title: data.title,
          costMinor: data.costMinor ?? null,
          currency: data.currency,
          servicedAt: data.servicedAt,
          notes: data.notes ?? null,
        },
      }),
    listMaintenanceLogs: (ownerId, assetId) =>
      prisma.maintenanceLog.findMany({
        where: { ownerId, assetId, archivedAt: null },
        orderBy: { servicedAt: 'desc' },
      }),

    createInsurancePolicy: (data) =>
      prisma.insurancePolicy.create({
        data: {
          ownerId: data.ownerId,
          title: data.title,
          policyType: data.policyType,
          insurer: data.insurer,
          policyNumber: data.policyNumber ?? null,
          coverageMinor: data.coverageMinor ?? null,
          premiumMinor: data.premiumMinor ?? null,
          currency: data.currency,
          startDate: data.startDate ?? null,
          renewalDate: data.renewalDate,
          assetId: data.assetId ?? null,
          metadata: (data.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      }),
    findInsurancePolicyById: (ownerId, id) =>
      prisma.insurancePolicy.findFirst({ where: { id, ownerId } }),
    updateInsurancePolicy: (_ownerId, id, data) => {
      const { metadata, ...rest } = data;
      return prisma.insurancePolicy.update({
        where: { id },
        data: {
          ...rest,
          ...(metadata !== undefined
            ? { metadata: (metadata ?? undefined) as Prisma.InputJsonValue | undefined }
            : {}),
        },
      });
    },
    listInsurancePolicies: (ownerId, includeArchived = false) =>
      prisma.insurancePolicy.findMany({
        where: { ownerId, ...(includeArchived ? {} : { archivedAt: null }) },
        orderBy: { renewalDate: 'asc' },
      }),
  };
}
