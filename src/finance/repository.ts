import type { PrismaClient } from '@prisma/client';

export type AccountRecord = {
  id: string;
  ownerId: string;
  name: string;
  type: 'BANK' | 'CASH' | 'WALLET' | 'CARD';
  currency: string;
  openingBalanceMinor: bigint;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type CategoryRecord = {
  id: string;
  ownerId: string;
  name: string;
  kind: 'INCOME' | 'EXPENSE';
  color: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type TransactionRecord = {
  id: string;
  ownerId: string;
  accountId: string | null;
  categoryId: string | null;
  type: 'INCOME' | 'EXPENSE' | 'DEBT_PAYMENT';
  amountMinor: bigint;
  currency: string;
  occurredAt: Date;
  note: string | null;
  debtId: string | null;
  recurringRuleId: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type DebtRecord = {
  id: string;
  ownerId: string;
  title: string;
  lender: string | null;
  principalMinor: bigint;
  remainingMinor: bigint;
  currency: string;
  interestRateBps: number | null;
  dueDate: Date | null;
  status: 'ACTIVE' | 'PAID';
  note: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type RecurringRuleRecord = {
  id: string;
  ownerId: string;
  title: string;
  type: 'INCOME' | 'EXPENSE' | 'DEBT_PAYMENT';
  amountMinor: bigint;
  currency: string;
  categoryId: string | null;
  accountId: string | null;
  cadence: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  dayOfMonth: number | null;
  nextDueDate: Date;
  active: boolean;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type TransactionFilter = {
  ownerId: string;
  fromUtc?: Date;
  toUtcExclusive?: Date;
  type?: 'INCOME' | 'EXPENSE' | 'DEBT_PAYMENT';
  categoryId?: string;
  accountId?: string;
  includeArchived?: boolean;
  limit?: number;
  offset?: number;
};

export interface FinanceRepository {
  createAccount(data: {
    ownerId: string;
    name: string;
    type: AccountRecord['type'];
    currency: string;
    openingBalanceMinor: bigint;
  }): Promise<AccountRecord>;
  listAccounts(ownerId: string, includeArchived?: boolean): Promise<AccountRecord[]>;
  findAccountById(ownerId: string, id: string): Promise<AccountRecord | null>;
  archiveAccount(ownerId: string, id: string, archivedAt: Date): Promise<AccountRecord | null>;

  createCategory(data: {
    ownerId: string;
    name: string;
    kind: CategoryRecord['kind'];
    color?: string | null;
  }): Promise<CategoryRecord>;
  listCategories(ownerId: string, kind?: CategoryRecord['kind']): Promise<CategoryRecord[]>;
  findCategoryByName(ownerId: string, name: string, kind: CategoryRecord['kind']): Promise<CategoryRecord | null>;

  createTransaction(data: {
    ownerId: string;
    accountId?: string | null;
    categoryId?: string | null;
    type: TransactionRecord['type'];
    amountMinor: bigint;
    currency: string;
    occurredAt: Date;
    note?: string | null;
    debtId?: string | null;
    recurringRuleId?: string | null;
  }): Promise<TransactionRecord>;
  findTransactionById(ownerId: string, id: string): Promise<TransactionRecord | null>;
  updateTransaction(
    ownerId: string,
    id: string,
    data: Partial<{
      accountId: string | null;
      categoryId: string | null;
      type: TransactionRecord['type'];
      amountMinor: bigint;
      currency: string;
      occurredAt: Date;
      note: string | null;
      archivedAt: Date | null;
    }>
  ): Promise<TransactionRecord>;
  listTransactions(filter: TransactionFilter): Promise<TransactionRecord[]>;

  createDebt(data: {
    ownerId: string;
    title: string;
    lender?: string | null;
    principalMinor: bigint;
    remainingMinor: bigint;
    currency: string;
    interestRateBps?: number | null;
    dueDate?: Date | null;
    note?: string | null;
  }): Promise<DebtRecord>;
  findDebtById(ownerId: string, id: string): Promise<DebtRecord | null>;
  listDebts(ownerId: string, includeArchived?: boolean): Promise<DebtRecord[]>;
  recordDebtPaymentAtomic(data: {
    ownerId: string;
    debtId: string;
    nextRemainingMinor: bigint;
    nextStatus: DebtRecord['status'];
    amountMinor: bigint;
    currency: string;
    accountId?: string | null;
    occurredAt: Date;
    note?: string | null;
  }): Promise<{ debt: DebtRecord; transaction: TransactionRecord }>;

  createRecurringRule(data: {
    ownerId: string;
    title: string;
    type: RecurringRuleRecord['type'];
    amountMinor: bigint;
    currency: string;
    categoryId?: string | null;
    accountId?: string | null;
    cadence: RecurringRuleRecord['cadence'];
    dayOfMonth?: number | null;
    nextDueDate: Date;
    active: boolean;
  }): Promise<RecurringRuleRecord>;
  findRecurringRuleById(ownerId: string, id: string): Promise<RecurringRuleRecord | null>;
  listRecurringRules(ownerId: string): Promise<RecurringRuleRecord[]>;
  updateRecurringNextDueDate(ownerId: string, id: string, nextDueDate: Date): Promise<RecurringRuleRecord>;
}

export function createPrismaFinanceRepository(prisma: PrismaClient): FinanceRepository {
  return {
    createAccount: (data) => prisma.account.create({ data }),
    listAccounts: (ownerId, includeArchived = false) =>
      prisma.account.findMany({
        where: { ownerId, ...(includeArchived ? {} : { archivedAt: null }) },
        orderBy: { name: 'asc' },
      }),
    findAccountById: (ownerId, id) => prisma.account.findFirst({ where: { id, ownerId } }),
    async archiveAccount(ownerId, id, archivedAt) {
      const existing = await prisma.account.findFirst({ where: { id, ownerId } });
      if (!existing) return null;
      return prisma.account.update({ where: { id }, data: { archivedAt } });
    },

    createCategory: (data) =>
      prisma.category.create({ data: { ...data, color: data.color ?? null } }),
    listCategories: (ownerId, kind) =>
      prisma.category.findMany({
        where: { ownerId, archivedAt: null, ...(kind ? { kind } : {}) },
        orderBy: { name: 'asc' },
      }),
    findCategoryByName: (ownerId, name, kind) =>
      prisma.category.findFirst({
        where: { ownerId, kind, archivedAt: null, name: { equals: name, mode: 'insensitive' } },
      }),

    createTransaction: (data) =>
      prisma.transaction.create({
        data: {
          ownerId: data.ownerId,
          accountId: data.accountId ?? null,
          categoryId: data.categoryId ?? null,
          type: data.type,
          amountMinor: data.amountMinor,
          currency: data.currency,
          occurredAt: data.occurredAt,
          note: data.note ?? null,
          debtId: data.debtId ?? null,
          recurringRuleId: data.recurringRuleId ?? null,
        },
      }),
    findTransactionById: (ownerId, id) => prisma.transaction.findFirst({ where: { id, ownerId } }),
    updateTransaction: (_ownerId, id, data) => prisma.transaction.update({ where: { id }, data }),
    listTransactions: (filter) =>
      prisma.transaction.findMany({
        where: {
          ownerId: filter.ownerId,
          ...(filter.includeArchived ? {} : { archivedAt: null }),
          ...(filter.type ? { type: filter.type } : {}),
          ...(filter.categoryId ? { categoryId: filter.categoryId } : {}),
          ...(filter.accountId ? { accountId: filter.accountId } : {}),
          ...(filter.fromUtc || filter.toUtcExclusive
            ? {
                occurredAt: {
                  ...(filter.fromUtc ? { gte: filter.fromUtc } : {}),
                  ...(filter.toUtcExclusive ? { lt: filter.toUtcExclusive } : {}),
                },
              }
            : {}),
        },
        orderBy: { occurredAt: 'desc' },
        ...(filter.limit !== undefined ? { take: filter.limit } : {}),
        ...(filter.offset !== undefined ? { skip: filter.offset } : {}),
      }),

    createDebt: (data) =>
      prisma.debt.create({
        data: {
          ownerId: data.ownerId,
          title: data.title,
          lender: data.lender ?? null,
          principalMinor: data.principalMinor,
          remainingMinor: data.remainingMinor,
          currency: data.currency,
          interestRateBps: data.interestRateBps ?? null,
          dueDate: data.dueDate ?? null,
          note: data.note ?? null,
        },
      }),
    findDebtById: (ownerId, id) => prisma.debt.findFirst({ where: { id, ownerId } }),
    listDebts: (ownerId, includeArchived = false) =>
      prisma.debt.findMany({
        where: { ownerId, ...(includeArchived ? {} : { archivedAt: null }) },
        orderBy: [{ status: 'asc' }, { dueDate: 'asc' }],
      }),
    async recordDebtPaymentAtomic(data) {
      return prisma.$transaction(async (tx) => {
        const debt = await tx.debt.update({
          where: { id: data.debtId },
          data: { remainingMinor: data.nextRemainingMinor, status: data.nextStatus },
        });
        const transaction = await tx.transaction.create({
          data: {
            ownerId: data.ownerId,
            debtId: data.debtId,
            accountId: data.accountId ?? null,
            type: 'DEBT_PAYMENT',
            amountMinor: data.amountMinor,
            currency: data.currency,
            occurredAt: data.occurredAt,
            note: data.note ?? null,
          },
        });
        return { debt, transaction };
      });
    },

    createRecurringRule: (data) =>
      prisma.recurringRule.create({
        data: {
          ownerId: data.ownerId,
          title: data.title,
          type: data.type,
          amountMinor: data.amountMinor,
          currency: data.currency,
          categoryId: data.categoryId ?? null,
          accountId: data.accountId ?? null,
          cadence: data.cadence,
          dayOfMonth: data.dayOfMonth ?? null,
          nextDueDate: data.nextDueDate,
          active: data.active,
        },
      }),
    findRecurringRuleById: (ownerId, id) => prisma.recurringRule.findFirst({ where: { id, ownerId } }),
    listRecurringRules: (ownerId) =>
      prisma.recurringRule.findMany({
        where: { ownerId, archivedAt: null },
        orderBy: { nextDueDate: 'asc' },
      }),
    updateRecurringNextDueDate: (_ownerId, id, nextDueDate) =>
      prisma.recurringRule.update({ where: { id }, data: { nextDueDate } }),
  };
}
