import type {
  ActorSource,
  CreateAsset,
  CreateMaintenanceLog,
  UpdateAsset,
  UpsertInsurancePolicy,
} from '@myverse/contracts';
import { notFound } from '../errors.js';
import type { SafetyService } from '../safety/service.js';
import {
  addDaysToDateString,
  dateStringToPrismaDate,
  getLocalDateString,
  prismaDateToDateString,
} from '../utils/dates.js';
import { formatMinorAmount, sumMinor } from '../utils/money.js';
import type {
  AssetRecord,
  AssetsRepository,
  InsurancePolicyRecord,
  MaintenanceLogRecord,
} from './repository.js';

export type AssetsServiceConfig = {
  defaultCurrency?: string;
  defaultTimeZone?: string;
  now?: () => Date;
};

export class AssetsService {
  private readonly defaultCurrency: string;
  private readonly defaultTimeZone: string;
  private readonly now: () => Date;

  constructor(
    private readonly repo: AssetsRepository,
    private readonly safetyService: SafetyService,
    config: AssetsServiceConfig = {}
  ) {
    this.defaultCurrency = (config.defaultCurrency ?? 'INR').toUpperCase();
    this.defaultTimeZone = config.defaultTimeZone ?? 'Asia/Kolkata';
    this.now = config.now ?? (() => new Date());
  }

  // Assets
  async createAsset(ownerId: string, input: CreateAsset, source: ActorSource = 'MANUAL') {
    const created = await this.repo.createAsset({
      ownerId,
      name: input.name,
      category: input.category,
      purchaseDate: input.purchaseDate ? dateStringToPrismaDate(input.purchaseDate) : null,
      purchaseCostMinor:
        input.purchaseCostMinor !== undefined ? BigInt(input.purchaseCostMinor) : null,
      currency: input.currency,
      identifier: input.identifier ?? null,
      metadata: input.metadata ?? null,
    });
    const dto = this.toAssetDto(created);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'CREATE',
      entityType: 'ASSET',
      entityId: created.id,
      after: dto,
    });
    return dto;
  }

  async listAssets(ownerId: string) {
    const rows = await this.repo.listAssets(ownerId, false);
    return rows.map((row) => this.toAssetDto(row));
  }

  async updateAsset(ownerId: string, id: string, input: UpdateAsset, source: ActorSource = 'MANUAL') {
    const existing = await this.repo.findAssetById(ownerId, id);
    if (!existing) throw notFound('Asset not found');

    const updated = await this.repo.updateAsset(ownerId, id, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.category !== undefined ? { category: input.category } : {}),
      ...(input.purchaseDate !== undefined
        ? { purchaseDate: dateStringToPrismaDate(input.purchaseDate) }
        : {}),
      ...(input.purchaseCostMinor !== undefined
        ? { purchaseCostMinor: BigInt(input.purchaseCostMinor) }
        : {}),
      ...(input.currency !== undefined ? { currency: input.currency } : {}),
      ...(input.identifier !== undefined ? { identifier: input.identifier } : {}),
      ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
    });
    const dto = this.toAssetDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'UPDATE',
      entityType: 'ASSET',
      entityId: id,
      before: this.toAssetDto(existing),
      after: dto,
    });
    return dto;
  }

  async archiveAsset(ownerId: string, id: string, source: ActorSource = 'MANUAL') {
    const existing = await this.repo.findAssetById(ownerId, id);
    if (!existing) throw notFound('Asset not found');
    const updated = await this.repo.updateAsset(ownerId, id, { archivedAt: this.now() });
    const dto = this.toAssetDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'ARCHIVE',
      entityType: 'ASSET',
      entityId: id,
      before: this.toAssetDto(existing),
      after: dto,
    });
    return dto;
  }

  // Maintenance logs
  async addMaintenanceLog(
    ownerId: string,
    input: CreateMaintenanceLog,
    source: ActorSource = 'MANUAL'
  ) {
    const asset = await this.repo.findAssetById(ownerId, input.assetId);
    if (!asset || asset.archivedAt !== null) throw notFound('Asset not found');

    const created = await this.repo.createMaintenanceLog({
      ownerId,
      assetId: input.assetId,
      title: input.title,
      costMinor: input.costMinor !== undefined ? BigInt(input.costMinor) : null,
      currency: input.currency,
      servicedAt: dateStringToPrismaDate(input.servicedAt),
      notes: input.notes ?? null,
    });
    const dto = this.toMaintenanceDto(created);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'CREATE',
      entityType: 'MAINTENANCE_LOG',
      entityId: created.id,
      after: dto,
    });
    return dto;
  }

  async listAssetMaintenance(ownerId: string, assetId: string) {
    const asset = await this.repo.findAssetById(ownerId, assetId);
    if (!asset) throw notFound('Asset not found');
    const logs = await this.repo.listMaintenanceLogs(ownerId, assetId);
    const totalMinor = sumMinor(logs.map((l) => l.costMinor ?? 0n));
    return {
      asset: this.toAssetDto(asset),
      logs: logs.map((l) => this.toMaintenanceDto(l)),
      totalMaintenanceMinor: totalMinor.toString(),
      formattedTotalMaintenance: formatMinorAmount(totalMinor, asset.currency || this.defaultCurrency),
    };
  }

  // Insurance policies
  async upsertInsurancePolicy(
    ownerId: string,
    input: UpsertInsurancePolicy,
    source: ActorSource = 'MANUAL'
  ) {
    if (input.assetId) {
      const asset = await this.repo.findAssetById(ownerId, input.assetId);
      if (!asset || asset.archivedAt !== null) throw notFound('Linked asset not found');
    }

    if (input.id) {
      const existing = await this.repo.findInsurancePolicyById(ownerId, input.id);
      if (!existing) throw notFound('Insurance policy not found');
      const updated = await this.repo.updateInsurancePolicy(ownerId, input.id, {
        title: input.title,
        policyType: input.policyType,
        insurer: input.insurer,
        policyNumber: input.policyNumber ?? null,
        coverageMinor: input.coverageMinor !== undefined ? BigInt(input.coverageMinor) : null,
        premiumMinor: input.premiumMinor !== undefined ? BigInt(input.premiumMinor) : null,
        currency: input.currency,
        startDate: input.startDate ? dateStringToPrismaDate(input.startDate) : null,
        renewalDate: dateStringToPrismaDate(input.renewalDate),
        assetId: input.assetId ?? null,
        metadata: input.metadata ?? null,
      });
      const dto = this.toPolicyDto(updated);
      await this.safetyService.recordActivity({
        ownerId,
        source,
        action: 'UPDATE',
        entityType: 'INSURANCE_POLICY',
        entityId: updated.id,
        before: this.toPolicyDto(existing),
        after: dto,
      });
      return dto;
    }

    const created = await this.repo.createInsurancePolicy({
      ownerId,
      title: input.title,
      policyType: input.policyType,
      insurer: input.insurer,
      policyNumber: input.policyNumber ?? null,
      coverageMinor: input.coverageMinor !== undefined ? BigInt(input.coverageMinor) : null,
      premiumMinor: input.premiumMinor !== undefined ? BigInt(input.premiumMinor) : null,
      currency: input.currency,
      startDate: input.startDate ? dateStringToPrismaDate(input.startDate) : null,
      renewalDate: dateStringToPrismaDate(input.renewalDate),
      assetId: input.assetId ?? null,
      metadata: input.metadata ?? null,
    });
    const dto = this.toPolicyDto(created);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'CREATE',
      entityType: 'INSURANCE_POLICY',
      entityId: created.id,
      after: dto,
    });
    return dto;
  }

  async listInsurancePolicies(ownerId: string) {
    const rows = await this.repo.listInsurancePolicies(ownerId, false);
    return rows.map((row) => this.toPolicyDto(row));
  }

  async archiveInsurancePolicy(ownerId: string, id: string, source: ActorSource = 'MANUAL') {
    const existing = await this.repo.findInsurancePolicyById(ownerId, id);
    if (!existing) throw notFound('Insurance policy not found');
    const updated = await this.repo.updateInsurancePolicy(ownerId, id, { archivedAt: this.now() });
    const dto = this.toPolicyDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'ARCHIVE',
      entityType: 'INSURANCE_POLICY',
      entityId: id,
      before: this.toPolicyDto(existing),
      after: dto,
    });
    return dto;
  }

  async getUpcomingRenewals(ownerId: string, days = 60, includeOverdue = true) {
    const todayStr = getLocalDateString(this.now(), this.defaultTimeZone);
    const horizonStr = addDaysToDateString(todayStr, days);
    const policies = await this.repo.listInsurancePolicies(ownerId, false);

    const matching = policies
      .map((policy) => {
        const renewalDate = prismaDateToDateString(policy.renewalDate);
        return {
          ...this.toPolicyDto(policy),
          overdue: renewalDate < todayStr,
        };
      })
      .filter((p) => {
        if (p.overdue && !includeOverdue) return false;
        return p.renewalDate <= horizonStr;
      })
      .sort((a, b) => a.renewalDate.localeCompare(b.renewalDate));

    return { policies: matching, windowDays: days, today: todayStr };
  }

  private toAssetDto(row: AssetRecord) {
    return {
      id: row.id,
      name: row.name,
      category: row.category,
      purchaseDate: row.purchaseDate ? prismaDateToDateString(row.purchaseDate) : null,
      purchaseCostMinor: row.purchaseCostMinor !== null ? row.purchaseCostMinor.toString() : null,
      currency: row.currency,
      identifier: row.identifier,
      metadata: row.metadata,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toMaintenanceDto(row: MaintenanceLogRecord) {
    return {
      id: row.id,
      assetId: row.assetId,
      title: row.title,
      costMinor: row.costMinor !== null ? row.costMinor.toString() : null,
      currency: row.currency,
      formattedCost: row.costMinor !== null ? formatMinorAmount(row.costMinor, row.currency) : null,
      servicedAt: prismaDateToDateString(row.servicedAt),
      notes: row.notes,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private toPolicyDto(row: InsurancePolicyRecord) {
    return {
      id: row.id,
      title: row.title,
      policyType: row.policyType,
      insurer: row.insurer,
      policyNumber: row.policyNumber,
      coverageMinor: row.coverageMinor !== null ? row.coverageMinor.toString() : null,
      premiumMinor: row.premiumMinor !== null ? row.premiumMinor.toString() : null,
      currency: row.currency,
      startDate: row.startDate ? prismaDateToDateString(row.startDate) : null,
      renewalDate: prismaDateToDateString(row.renewalDate),
      assetId: row.assetId,
      metadata: row.metadata,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
