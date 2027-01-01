import type {
  ActorSource,
  CreateAccount,
  CreateCategory,
  CreateDebt,
  CreateRecurringRule,
  CreateTransaction,
  RecordDebtPayment,
  UpdateTransaction,
} from '@myverse/contracts';
import { badRequest, notFound } from '../errors.js';
import type { SafetyService } from '../safety/service.js';
import {
  computeNextDueDate,
  dateStringToPrismaDate,
  getLocalDateString,
  getLocalDayUtcRange,
  getLocalMonthUtcRange,
  prismaDateToDateString,
} from '../utils/dates.js';
import { formatMinorAmount, subtractMinor, sumMinor } from '../utils/money.js';
import type {
  AccountRecord,
  DebtRecord,
  FinanceRepository,
  RecurringRuleRecord,
  TransactionRecord,
} from './repository.js';

export type FinanceServiceConfig = {
  defaultCurrency?: string;
  defaultTimeZone?: string;
  now?: () => Date;
};

export class FinanceService {
  private readonly defaultCurrency: string;
  private readonly defaultTimeZone: string;
  private readonly now: () => Date;

  constructor(
    private readonly repo: FinanceRepository,
    private readonly safetyService: SafetyService,
    config: FinanceServiceConfig = {}
  ) {
    this.defaultCurrency = (config.defaultCurrency ?? 'INR').toUpperCase();
    this.defaultTimeZone = config.defaultTimeZone ?? 'Asia/Kolkata';
    this.now = config.now ?? (() => new Date());

    this.safetyService.registerUndoHandler('TRANSACTION', async (entry) => {
      if (entry.action === 'CREATE') {
        const archived = await this.repo.updateTransaction(entry.ownerId, entry.entityId, {
          archivedAt: this.now(),
        });
        return { restoredState: this.toTransactionDto(archived) };
      }
      if (entry.action === 'ARCHIVE') {
        const restored = await this.repo.updateTransaction(entry.ownerId, entry.entityId, {
          archivedAt: null,
        });
        return { restoredState: this.toTransactionDto(restored) };
      }
      if (entry.action === 'UPDATE' && entry.before && typeof entry.before === 'object') {
        const prev = entry.before as Record<string, unknown>;
        const restored = await this.repo.updateTransaction(entry.ownerId, entry.entityId, {
          accountId: (prev.accountId as string | null | undefined) ?? null,
          categoryId: (prev.categoryId as string | null | undefined) ?? null,
          type: prev.type as TransactionRecord['type'],
          amountMinor: BigInt(String(prev.amountMinor)),
          currency: String(prev.currency),
          occurredAt: new Date(String(prev.occurredAt)),
          note: (prev.note as string | null | undefined) ?? null,
        });
        return { restoredState: this.toTransactionDto(restored) };
      }
      throw badRequest(`Cannot undo transaction action "${entry.action}"`);
    });
  }

  // Accounts
  async createAccount(ownerId: string, input: CreateAccount, source: ActorSource = 'MANUAL') {
    const created = await this.repo.createAccount({
      ownerId,
      name: input.name,
      type: input.type,
      currency: input.currency,
      openingBalanceMinor: BigInt(input.openingBalanceMinor),
    });
    const dto = this.toAccountDto(created);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'CREATE',
      entityType: 'ACCOUNT',
      entityId: created.id,
      after: dto,
    });
    return dto;
  }

  async listAccounts(ownerId: string) {
    const rows = await this.repo.listAccounts(ownerId, false);
    return rows.map((row) => this.toAccountDto(row));
  }

  async archiveAccount(ownerId: string, id: string, source: ActorSource = 'MANUAL') {
    const existing = await this.repo.findAccountById(ownerId, id);
    if (!existing) throw notFound('Account not found');
    const updated = await this.repo.archiveAccount(ownerId, id, this.now());
    if (!updated) throw notFound('Account not found');
    const dto = this.toAccountDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'ARCHIVE',
      entityType: 'ACCOUNT',
      entityId: id,
      before: this.toAccountDto(existing),
      after: dto,
    });
    return dto;
  }

  // Categories
  async createCategory(ownerId: string, input: CreateCategory, source: ActorSource = 'MANUAL') {
    const created = await this.repo.createCategory({
      ownerId,
      name: input.name,
      kind: input.kind,
      color: input.color,
    });
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'CREATE',
      entityType: 'CATEGORY',
      entityId: created.id,
      after: created,
    });
    return created;
  }

  async listCategories(ownerId: string, kind?: 'INCOME' | 'EXPENSE') {
    return this.repo.listCategories(ownerId, kind);
  }

  // Transactions
  async createTransaction(
    ownerId: string,
    input: CreateTransaction,
    source: ActorSource = 'MANUAL'
  ) {
    let categoryId = input.categoryId ?? null;
    if (!categoryId && input.categoryName) {
      const kind = input.type === 'INCOME' ? 'INCOME' : 'EXPENSE';
      const existing = await this.repo.findCategoryByName(ownerId, input.categoryName, kind);
      if (existing) {
        categoryId = existing.id;
      } else {
        const createdCat = await this.repo.createCategory({
          ownerId,
          name: input.categoryName,
          kind,
        });
        categoryId = createdCat.id;
      }
    }

    const occurredAt = input.occurredAt ? new Date(input.occurredAt) : this.now();
    const created = await this.repo.createTransaction({
      ownerId,
      accountId: input.accountId ?? null,
      categoryId,
      type: input.type,
      amountMinor: BigInt(input.amountMinor),
      currency: input.currency,
      occurredAt,
      note: input.note ?? null,
      debtId: input.debtId ?? null,
      recurringRuleId: input.recurringRuleId ?? null,
    });
    const dto = this.toTransactionDto(created);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'CREATE',
      entityType: 'TRANSACTION',
      entityId: created.id,
      after: dto,
    });
    return dto;
  }

  async updateTransaction(
    ownerId: string,
    id: string,
    input: UpdateTransaction,
    source: ActorSource = 'MANUAL'
  ) {
    const existing = await this.repo.findTransactionById(ownerId, id);
    if (!existing) throw notFound('Transaction not found');

    const updated = await this.repo.updateTransaction(ownerId, id, {
      ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
      ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
      ...(input.type !== undefined ? { type: input.type } : {}),
      ...(input.amountMinor !== undefined ? { amountMinor: BigInt(input.amountMinor) } : {}),
      ...(input.currency !== undefined ? { currency: input.currency } : {}),
      ...(input.occurredAt !== undefined ? { occurredAt: new Date(input.occurredAt) } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    });
    const dto = this.toTransactionDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'UPDATE',
      entityType: 'TRANSACTION',
      entityId: id,
      before: this.toTransactionDto(existing),
      after: dto,
    });
    return dto;
  }

  async archiveTransaction(ownerId: string, id: string, source: ActorSource = 'MANUAL') {
    const existing = await this.repo.findTransactionById(ownerId, id);
    if (!existing) throw notFound('Transaction not found');
    const updated = await this.repo.updateTransaction(ownerId, id, { archivedAt: this.now() });
    const dto = this.toTransactionDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'ARCHIVE',
      entityType: 'TRANSACTION',
      entityId: id,
      before: this.toTransactionDto(existing),
      after: dto,
    });
    return dto;
  }

  async listTransactions(
    ownerId: string,
    query: {
      from?: string;
      to?: string;
      type?: TransactionRecord['type'];
      categoryId?: string;
      accountId?: string;
      includeArchived?: boolean;
      limit?: number;
      offset?: number;
    }
  ) {
    const fromUtc = query.from
      ? getLocalDayUtcRange(query.from, this.defaultTimeZone).startUtc
      : undefined;
    const toUtcExclusive = query.to
      ? getLocalDayUtcRange(query.to, this.defaultTimeZone).endUtcExclusive
      : undefined;

    const rows = await this.repo.listTransactions({
      ownerId,
      fromUtc,
      toUtcExclusive,
      type: query.type,
      categoryId: query.categoryId,
      accountId: query.accountId,
      includeArchived: query.includeArchived,
      limit: query.limit,
      offset: query.offset,
    });
    const totalMinor = sumMinor(rows.map((r) => r.amountMinor));
    return {
      transactions: rows.map((row) => this.toTransactionDto(row)),
      totalMinor: totalMinor.toString(),
      formattedTotal: formatMinorAmount(totalMinor, this.defaultCurrency),
    };
  }

  async getDailySummary(ownerId: string, dateStr?: string) {
    const targetDate = dateStr ?? getLocalDateString(this.now(), this.defaultTimeZone);
    const { startUtc, endUtcExclusive } = getLocalDayUtcRange(targetDate, this.defaultTimeZone);

    const [rows, categories] = await Promise.all([
      this.repo.listTransactions({
        ownerId,
        fromUtc: startUtc,
        toUtcExclusive: endUtcExclusive,
        includeArchived: false,
      }),
      this.repo.listCategories(ownerId),
    ]);

    const catMap = new Map(categories.map((c) => [c.id, c.name]));
    const expenses = rows.filter((r) => r.type === 'EXPENSE');
    const incomes = rows.filter((r) => r.type === 'INCOME');
    const totalExpenseMinor = sumMinor(expenses.map((r) => r.amountMinor));
    const totalIncomeMinor = sumMinor(incomes.map((r) => r.amountMinor));

    const buckets = new Map<
      string,
      { categoryId: string | null; categoryName: string; totalMinor: bigint; count: number }
    >();
    for (const exp of expenses) {
      const key = exp.categoryId ?? '__uncategorized__';
      const existing = buckets.get(key);
      if (existing) {
        existing.totalMinor += exp.amountMinor;
        existing.count += 1;
      } else {
        buckets.set(key, {
          categoryId: exp.categoryId,
          categoryName: exp.categoryId ? (catMap.get(exp.categoryId) ?? 'Unknown') : 'Uncategorized',
          totalMinor: exp.amountMinor,
          count: 1,
        });
      }
    }

    const breakdown = [...buckets.values()]
      .sort((a, b) => (b.totalMinor > a.totalMinor ? 1 : b.totalMinor < a.totalMinor ? -1 : 0))
      .map((item) => ({
        categoryId: item.categoryId,
        categoryName: item.categoryName,
        totalMinor: item.totalMinor.toString(),
        formattedTotal: formatMinorAmount(item.totalMinor, this.defaultCurrency),
        count: item.count,
      }));

    return {
      date: targetDate,
      currency: this.defaultCurrency,
      totalExpenseMinor: totalExpenseMinor.toString(),
      formattedTotalExpense: formatMinorAmount(totalExpenseMinor, this.defaultCurrency),
      totalIncomeMinor: totalIncomeMinor.toString(),
      expenseCount: expenses.length,
      expenses: expenses.map((row) => this.toTransactionDto(row)),
      breakdown,
    };
  }

  async getMonthSummary(ownerId: string, yearMonth?: string) {
    const targetMonth =
      yearMonth ?? getLocalDateString(this.now(), this.defaultTimeZone).slice(0, 7);
    const { periodStart, periodEnd, startUtc, endUtcExclusive } = getLocalMonthUtcRange(
      targetMonth,
      this.defaultTimeZone
    );

    const [rows, debts] = await Promise.all([
      this.repo.listTransactions({
        ownerId,
        fromUtc: startUtc,
        toUtcExclusive: endUtcExclusive,
        includeArchived: false,
      }),
      this.repo.listDebts(ownerId, false),
    ]);

    const totalIncomeMinor = sumMinor(
      rows.filter((r) => r.type === 'INCOME').map((r) => r.amountMinor)
    );
    const totalExpenseMinor = sumMinor(
      rows.filter((r) => r.type === 'EXPENSE').map((r) => r.amountMinor)
    );
    const totalDebtPaymentsMinor = sumMinor(
      rows.filter((r) => r.type === 'DEBT_PAYMENT').map((r) => r.amountMinor)
    );
    const netCashFlowMinor = subtractMinor(
      subtractMinor(totalIncomeMinor, totalExpenseMinor),
      totalDebtPaymentsMinor
    );
    const activeDebts = debts.filter((d) => d.status === 'ACTIVE');
    const totalOutstandingDebtMinor = sumMinor(activeDebts.map((d) => d.remainingMinor));

    return {
      periodStart,
      periodEnd,
      currency: this.defaultCurrency,
      totalIncomeMinor: totalIncomeMinor.toString(),
      totalExpenseMinor: totalExpenseMinor.toString(),
      totalDebtPaymentsMinor: totalDebtPaymentsMinor.toString(),
      netCashFlowMinor: netCashFlowMinor.toString(),
      totalOutstandingDebtMinor: totalOutstandingDebtMinor.toString(),
      transactionCount: rows.length,
      activeDebtCount: activeDebts.length,
    };
  }

  // Debts
  async createDebt(ownerId: string, input: CreateDebt, source: ActorSource = 'MANUAL') {
    const principalMinor = BigInt(input.principalMinor);
    const remainingMinor =
      input.remainingMinor !== undefined ? BigInt(input.remainingMinor) : principalMinor;

    const created = await this.repo.createDebt({
      ownerId,
      title: input.title,
      lender: input.lender ?? null,
      principalMinor,
      remainingMinor,
      currency: input.currency,
      interestRateBps: input.interestRateBps ?? null,
      dueDate: input.dueDate ? dateStringToPrismaDate(input.dueDate) : null,
      note: input.note ?? null,
    });
    const dto = this.toDebtDto(created);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'CREATE',
      entityType: 'DEBT',
      entityId: created.id,
      after: dto,
    });
    return dto;
  }

  async listDebts(ownerId: string) {
    const rows = await this.repo.listDebts(ownerId, false);
    const active = rows.filter((d) => d.status === 'ACTIVE');
    const totalOutstandingMinor = sumMinor(active.map((d) => d.remainingMinor));
    return {
      debts: rows.map((row) => this.toDebtDto(row)),
      totalOutstandingMinor: totalOutstandingMinor.toString(),
      formattedTotalOutstanding: formatMinorAmount(totalOutstandingMinor, this.defaultCurrency),
    };
  }

  async recordDebtPayment(
    ownerId: string,
    input: RecordDebtPayment,
    source: ActorSource = 'MANUAL'
  ) {
    const debt = await this.repo.findDebtById(ownerId, input.debtId);
    if (!debt || debt.archivedAt !== null) throw notFound('Debt not found');

    const paymentMinor = BigInt(input.amountMinor);
    if (paymentMinor > debt.remainingMinor && !input.allowOverpayment) {
      throw badRequest(
        `Payment exceeds remaining debt balance (${formatMinorAmount(debt.remainingMinor, debt.currency)})`
      );
    }

    const nextRemainingMinor =
      paymentMinor >= debt.remainingMinor ? 0n : subtractMinor(debt.remainingMinor, paymentMinor);
    const nextStatus: DebtRecord['status'] = nextRemainingMinor === 0n ? 'PAID' : 'ACTIVE';

    const { debt: updatedDebt, transaction } = await this.repo.recordDebtPaymentAtomic({
      ownerId,
      debtId: debt.id,
      nextRemainingMinor,
      nextStatus,
      amountMinor: paymentMinor,
      currency: input.currency,
      accountId: input.accountId ?? null,
      occurredAt: input.occurredAt ? new Date(input.occurredAt) : this.now(),
      note: input.note ?? `Debt payment: ${debt.title}`,
    });

    const debtDto = this.toDebtDto(updatedDebt);
    const txDto = this.toTransactionDto(transaction);

    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'DEBT_PAYMENT',
      entityType: 'DEBT',
      entityId: debt.id,
      before: this.toDebtDto(debt),
      after: debtDto,
    });

    return { debt: debtDto, transaction: txDto };
  }

  // Recurring rules
  async createRecurringRule(
    ownerId: string,
    input: CreateRecurringRule,
    source: ActorSource = 'MANUAL'
  ) {
    const nextDueDate = dateStringToPrismaDate(input.nextDueDate);
    const dayOfMonth = input.dayOfMonth ?? nextDueDate.getUTCDate();
    const created = await this.repo.createRecurringRule({
      ownerId,
      title: input.title,
      type: input.type,
      amountMinor: BigInt(input.amountMinor),
      currency: input.currency,
      categoryId: input.categoryId ?? null,
      accountId: input.accountId ?? null,
      cadence: input.cadence,
      dayOfMonth,
      nextDueDate,
      active: input.active,
    });
    const dto = this.toRecurringDto(created);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'CREATE',
      entityType: 'RECURRING_RULE',
      entityId: created.id,
      after: dto,
    });
    return dto;
  }

  async listRecurringRules(ownerId: string) {
    const rows = await this.repo.listRecurringRules(ownerId);
    return rows.map((row) => this.toRecurringDto(row));
  }

  async advanceRecurringRule(ownerId: string, id: string, source: ActorSource = 'MANUAL') {
    const existing = await this.repo.findRecurringRuleById(ownerId, id);
    if (!existing || existing.archivedAt !== null) throw notFound('Recurring rule not found');
    const currentStr = prismaDateToDateString(existing.nextDueDate);
    const nextStr = computeNextDueDate(
      currentStr,
      existing.cadence,
      existing.dayOfMonth ?? undefined
    );
    const updated = await this.repo.updateRecurringNextDueDate(
      ownerId,
      id,
      dateStringToPrismaDate(nextStr)
    );
    const dto = this.toRecurringDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'UPDATE',
      entityType: 'RECURRING_RULE',
      entityId: id,
      before: this.toRecurringDto(existing),
      after: dto,
    });
    return dto;
  }

  private toAccountDto(row: AccountRecord) {
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      currency: row.currency,
      openingBalanceMinor: row.openingBalanceMinor.toString(),
      formattedOpeningBalance: formatMinorAmount(row.openingBalanceMinor, row.currency),
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toTransactionDto(row: TransactionRecord) {
    return {
      id: row.id,
      accountId: row.accountId,
      categoryId: row.categoryId,
      type: row.type,
      amountMinor: row.amountMinor.toString(),
      currency: row.currency,
      formattedAmount: formatMinorAmount(row.amountMinor, row.currency),
      occurredAt: row.occurredAt.toISOString(),
      localDate: getLocalDateString(row.occurredAt, this.defaultTimeZone),
      note: row.note,
      debtId: row.debtId,
      recurringRuleId: row.recurringRuleId,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toDebtDto(row: DebtRecord) {
    return {
      id: row.id,
      title: row.title,
      lender: row.lender,
      principalMinor: row.principalMinor.toString(),
      remainingMinor: row.remainingMinor.toString(),
      currency: row.currency,
      formattedRemaining: formatMinorAmount(row.remainingMinor, row.currency),
      interestRateBps: row.interestRateBps,
      dueDate: row.dueDate ? prismaDateToDateString(row.dueDate) : null,
      status: row.status,
      note: row.note,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private toRecurringDto(row: RecurringRuleRecord) {
    return {
      id: row.id,
      title: row.title,
      type: row.type,
      amountMinor: row.amountMinor.toString(),
      currency: row.currency,
      formattedAmount: formatMinorAmount(row.amountMinor, row.currency),
      categoryId: row.categoryId,
      accountId: row.accountId,
      cadence: row.cadence,
      dayOfMonth: row.dayOfMonth,
      nextDueDate: prismaDateToDateString(row.nextDueDate),
      active: row.active,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
