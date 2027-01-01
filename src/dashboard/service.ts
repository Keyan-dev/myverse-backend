import type { SearchDomain } from '@myverse/contracts';
import type { AssetsService } from '../assets/service.js';
import type { DocumentsService } from '../documents/service.js';
import type { FinanceService } from '../finance/service.js';
import type { JournalService } from '../journal/service.js';
import { redactForAudit } from '../safety/redact.js';
import type { SafetyService } from '../safety/service.js';
import type { TasksService } from '../tasks/service.js';
import { getLocalDateString } from '../utils/dates.js';
import { recordsToCsv } from './csv.js';

export type DashboardServiceDeps = {
  financeService: FinanceService;
  tasksService: TasksService;
  documentsService: DocumentsService;
  assetsService: AssetsService;
  journalService: JournalService;
  safetyService: SafetyService;
  defaultCurrency?: string;
  defaultTimeZone?: string;
  now?: () => Date;
};

const ALL_DOMAINS: SearchDomain[] = [
  'finance',
  'tasks',
  'reminders',
  'documents',
  'assets',
  'insurance',
  'journal',
];

export class DashboardService {
  private readonly defaultCurrency: string;
  private readonly defaultTimeZone: string;
  private readonly now: () => Date;

  constructor(private readonly deps: DashboardServiceDeps) {
    this.defaultCurrency = (deps.defaultCurrency ?? 'INR').toUpperCase();
    this.defaultTimeZone = deps.defaultTimeZone ?? 'Asia/Kolkata';
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * Computes a unified home summary directly from backend records (zero AI token usage).
   */
  async getDashboardSummary(ownerId: string) {
    const now = this.now();
    const todayStr = getLocalDateString(now, this.defaultTimeZone);

    const [
      financeMonth,
      financeDaily,
      openTasks,
      upcomingTasksAndReminders,
      upcomingRenewals,
      pendingActions,
      todayJournalEntries,
      todaySummary,
      recentActivity,
    ] = await Promise.all([
      this.deps.financeService.getMonthSummary(ownerId),
      this.deps.financeService.getDailySummary(ownerId, todayStr),
      this.deps.tasksService.listTasks(ownerId, { status: 'OPEN', includeArchived: false }),
      this.deps.tasksService.getUpcoming(ownerId, 30, true),
      this.deps.assetsService.getUpcomingRenewals(ownerId, 60, true),
      this.deps.safetyService.listPendingActions(ownerId, 'PENDING'),
      this.deps.journalService.listEntries(ownerId, { from: todayStr, to: todayStr }),
      this.deps.journalService.getDailySummary(ownerId, todayStr),
      this.deps.safetyService.listActivity(ownerId, 10, 0),
    ]);

    const upcomingReminderCount = upcomingTasksAndReminders.items.filter(
      (i) => i.sourceType === 'REMINDER'
    ).length;

    return {
      generatedAt: now.toISOString(),
      currency: this.defaultCurrency,
      todayExpenseMinor: financeDaily.totalExpenseMinor,
      todayExpenseFormatted: financeDaily.formattedTotalExpense,
      todayJournalEntryCount: todayJournalEntries.length,
      todaySummaryGenerated: todaySummary !== null,
      finance: financeMonth,
      openTaskCount: openTasks.length,
      upcomingReminderCount,
      upcomingRenewalCount: upcomingRenewals.policies.length,
      pendingActionCount: pendingActions.length,
      recentActivity,
    };
  }

  async searchAll(
    ownerId: string,
    input: { q: string; domains?: SearchDomain[]; limitPerDomain?: number }
  ) {
    const term = input.q.trim().toLowerCase();
    const limit = input.limitPerDomain ?? 5;
    const activeDomains = new Set<SearchDomain>(
      input.domains && input.domains.length > 0 ? input.domains : ALL_DOMAINS
    );

    const results: Record<string, unknown[]> = {};

    if (activeDomains.has('finance')) {
      const [txRes, debtRes] = await Promise.all([
        this.deps.financeService.listTransactions(ownerId, { limit: 100 }),
        this.deps.financeService.listDebts(ownerId),
      ]);
      const matchingTx = txRes.transactions
        .filter((t) => (t.note ?? '').toLowerCase().includes(term))
        .slice(0, limit);
      const matchingDebts = debtRes.debts
        .filter(
          (d) =>
            d.title.toLowerCase().includes(term) ||
            (d.lender ?? '').toLowerCase().includes(term) ||
            (d.note ?? '').toLowerCase().includes(term)
        )
        .slice(0, limit);
      results.finance = [
        ...matchingTx.map((item) => ({ kind: 'TRANSACTION', ...item })),
        ...matchingDebts.map((item) => ({ kind: 'DEBT', ...item })),
      ].slice(0, limit);
    }

    if (activeDomains.has('tasks')) {
      const tasks = await this.deps.tasksService.listTasks(ownerId);
      results.tasks = tasks
        .filter(
          (t) =>
            t.title.toLowerCase().includes(term) ||
            (t.notes ?? '').toLowerCase().includes(term)
        )
        .slice(0, limit);
    }

    if (activeDomains.has('reminders')) {
      const reminders = await this.deps.tasksService.listReminders(ownerId);
      results.reminders = reminders
        .filter((r) => r.title.toLowerCase().includes(term))
        .slice(0, limit);
    }

    if (activeDomains.has('documents')) {
      results.documents = await this.deps.documentsService.searchDocuments(ownerId, {
        q: input.q,
        limit,
        offset: 0,
        includeArchived: false,
      });
    }

    if (activeDomains.has('assets')) {
      const assets = await this.deps.assetsService.listAssets(ownerId);
      results.assets = assets
        .filter(
          (a) =>
            a.name.toLowerCase().includes(term) ||
            a.category.toLowerCase().includes(term) ||
            (a.identifier ?? '').toLowerCase().includes(term)
        )
        .slice(0, limit);
    }

    if (activeDomains.has('insurance')) {
      const policies = await this.deps.assetsService.listInsurancePolicies(ownerId);
      results.insurance = policies
        .filter(
          (p) =>
            p.title.toLowerCase().includes(term) ||
            p.insurer.toLowerCase().includes(term) ||
            p.policyType.toLowerCase().includes(term) ||
            (p.policyNumber ?? '').toLowerCase().includes(term)
        )
        .slice(0, limit);
    }

    if (activeDomains.has('journal')) {
      const [entries, summaries] = await Promise.all([
        this.deps.journalService.listEntries(ownerId, { q: input.q, limit }),
        this.deps.journalService.listSummaries(ownerId, { q: input.q, limit }),
      ]);
      results.journal = [
        ...entries.map((item) => ({ kind: 'JOURNAL_ENTRY', ...item })),
        ...summaries.map((item) => ({ kind: 'DAILY_SUMMARY', ...item })),
      ].slice(0, limit);
    }

    return { query: input.q, results };
  }

  async exportData(
    ownerId: string,
    input: { format: 'json' | 'csv'; domains?: SearchDomain[] }
  ): Promise<{ contentType: string; filename: string; body: string }> {
    const activeDomains = new Set<SearchDomain>(
      input.domains && input.domains.length > 0 ? input.domains : ALL_DOMAINS
    );
    const dateTag = getLocalDateString(this.now(), this.defaultTimeZone);

    const payload: Record<string, unknown> = {
      exportedAt: this.now().toISOString(),
      currency: this.defaultCurrency,
    };

    const flatRows: Array<Record<string, unknown>> = [];

    if (activeDomains.has('finance')) {
      const [txRes, debtRes, rules] = await Promise.all([
        this.deps.financeService.listTransactions(ownerId, { limit: 1000 }),
        this.deps.financeService.listDebts(ownerId),
        this.deps.financeService.listRecurringRules(ownerId),
      ]);
      payload.finance = {
        transactions: txRes.transactions,
        debts: debtRes.debts,
        recurringRules: rules,
      };
      for (const t of txRes.transactions) {
        flatRows.push({
          domain: 'finance',
          recordType: t.type,
          id: t.id,
          date: t.localDate,
          title: t.note ?? '',
          amountMinor: t.amountMinor,
          currency: t.currency,
          details: '',
        });
      }
      for (const d of debtRes.debts) {
        flatRows.push({
          domain: 'finance',
          recordType: 'DEBT',
          id: d.id,
          date: d.dueDate ?? '',
          title: d.title,
          amountMinor: d.remainingMinor,
          currency: d.currency,
          details: d.note ?? '',
        });
      }
    }

    if (activeDomains.has('tasks')) {
      const tasks = await this.deps.tasksService.listTasks(ownerId);
      payload.tasks = tasks;
      for (const t of tasks) {
        flatRows.push({
          domain: 'tasks',
          recordType: t.status,
          id: t.id,
          date: t.dueAt ?? '',
          title: t.title,
          amountMinor: '',
          currency: '',
          details: t.notes ?? '',
        });
      }
    }

    if (activeDomains.has('reminders')) {
      const reminders = await this.deps.tasksService.listReminders(ownerId);
      payload.reminders = reminders;
      for (const r of reminders) {
        flatRows.push({
          domain: 'reminders',
          recordType: r.cadence,
          id: r.id,
          date: r.dueAt,
          title: r.title,
          amountMinor: '',
          currency: '',
          details: r.status,
        });
      }
    }

    if (activeDomains.has('documents')) {
      const docs = await this.deps.documentsService.searchDocuments(ownerId, {
        limit: 100,
        offset: 0,
        includeArchived: false,
      });
      payload.documents = docs;
      for (const d of docs) {
        flatRows.push({
          domain: 'documents',
          recordType: d.category,
          id: d.id,
          date: d.createdAt,
          title: d.title,
          amountMinor: '',
          currency: '',
          details: d.tags.join(';'),
        });
      }
    }

    if (activeDomains.has('assets')) {
      const assets = await this.deps.assetsService.listAssets(ownerId);
      payload.assets = assets;
      for (const a of assets) {
        flatRows.push({
          domain: 'assets',
          recordType: a.category,
          id: a.id,
          date: a.purchaseDate ?? '',
          title: a.name,
          amountMinor: a.purchaseCostMinor ?? '',
          currency: a.currency,
          details: a.identifier ?? '',
        });
      }
    }

    if (activeDomains.has('insurance')) {
      const policies = await this.deps.assetsService.listInsurancePolicies(ownerId);
      payload.insurance = policies;
      for (const p of policies) {
        flatRows.push({
          domain: 'insurance',
          recordType: p.policyType,
          id: p.id,
          date: p.renewalDate,
          title: p.title,
          amountMinor: p.premiumMinor ?? '',
          currency: p.currency,
          details: p.insurer,
        });
      }
    }

    if (activeDomains.has('journal')) {
      const [entries, summaries] = await Promise.all([
        this.deps.journalService.listEntries(ownerId, { limit: 1000 }),
        this.deps.journalService.listSummaries(ownerId, { limit: 365 }),
      ]);
      payload.journal = { entries, summaries };
      for (const e of entries) {
        flatRows.push({
          domain: 'journal',
          recordType: e.entryType,
          id: e.id,
          date: e.entryDate,
          title: e.title ?? '',
          amountMinor: '',
          currency: '',
          details: e.content,
        });
      }
      for (const s of summaries) {
        flatRows.push({
          domain: 'journal',
          recordType: 'DAILY_SUMMARY',
          id: s.id,
          date: s.summaryDate,
          title: `Daily summary ${s.summaryDate}`,
          amountMinor: s.statsSnapshot.totalExpenseMinor,
          currency: s.statsSnapshot.currency,
          details: s.narrative,
        });
      }
    }

    const sanitizedPayload = redactForAudit(payload);

    if (input.format === 'csv') {
      const sanitizedRows = redactForAudit(flatRows) as Array<Record<string, unknown>>;
      const headers = ['domain', 'recordType', 'id', 'date', 'title', 'amountMinor', 'currency', 'details'];
      return {
        contentType: 'text/csv; charset=utf-8',
        filename: `myverse-export-${dateTag}.csv`,
        body: recordsToCsv(headers, sanitizedRows),
      };
    }

    return {
      contentType: 'application/json; charset=utf-8',
      filename: `myverse-export-${dateTag}.json`,
      body: JSON.stringify(sanitizedPayload, null, 2),
    };
  }
}
