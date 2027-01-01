import {
  cancelActionSchema,
  confirmActionSchema,
  confirmDocumentUploadSchema,
  createAssetSchema,
  createDebtSchema,
  createJournalEntrySchema,
  createMaintenanceLogSchema,
  createRecurringRuleSchema,
  createReminderSchema,
  createTaskSchema,
  createTransactionSchema,
  crossDomainSearchQuerySchema,
  isoDateSchema,
  listJournalEntriesQuerySchema,
  listTransactionsQuerySchema,
  prepareDocumentUploadSchema,
  proposeArchiveSchema,
  proposeReplaceDocumentSchema,
  recordDebtPaymentSchema,
  searchDocumentsQuerySchema,
  undoActivitySchema,
  upcomingRenewalsQuerySchema,
  upcomingWindowQuerySchema,
  updateJournalEntrySchema,
  updateTaskSchema,
  updateTransactionSchema,
  upsertInsurancePolicySchema,
  uuidSchema,
} from '@myverse/contracts';
import { z } from 'zod';
import type { AssetsService } from '../assets/service.js';
import type { DashboardService } from '../dashboard/service.js';
import type { DocumentsService } from '../documents/service.js';
import type { FinanceService } from '../finance/service.js';
import type { JournalService } from '../journal/service.js';
import type { SafetyService } from '../safety/service.js';
import type { TasksService } from '../tasks/service.js';
import { getLocalDateString } from '../utils/dates.js';
import type { AiOrchestrator } from './orchestrator.js';
import type { AiToolDefinition } from './types.js';

export type MyVerseToolDeps = {
  financeService: FinanceService;
  tasksService: TasksService;
  documentsService: DocumentsService;
  assetsService: AssetsService;
  journalService: JournalService;
  dashboardService: DashboardService;
  safetyService: SafetyService;
  source?: 'AI_AGENT' | 'MCP';
  defaultTimeZone?: string;
  getOrchestrator?: () => AiOrchestrator | undefined;
};

export async function summarizeDayWithGrounding(params: {
  ownerId: string;
  date?: string;
  forceRegenerate?: boolean;
  journalService: JournalService;
  orchestrator: AiOrchestrator;
  source?: 'AI_AGENT' | 'MCP';
  defaultTimeZone?: string;
}) {
  const targetDate =
    params.date ?? getLocalDateString(new Date(), params.defaultTimeZone ?? 'Asia/Kolkata');
  const dayView = await params.journalService.getDayView(params.ownerId, targetDate);

  if (dayView.summary && !params.forceRegenerate) {
    return {
      summary: dayView.summary,
      cached: true,
      externalService: false,
      providerName: 'cache',
    };
  }

  const aiOut = await params.orchestrator.generateDailySummary({
    date: dayView.date,
    statsSnapshot: dayView.statsSnapshot as Record<string, unknown>,
    entries: dayView.entries.map((e) => ({
      entryType: e.entryType,
      title: e.title,
      content: e.content,
      mood: e.mood,
    })),
    completedTaskTitles: dayView.completedTasks.map((t) => t.title),
  });

  const saved = await params.journalService.saveGeneratedSummary(params.ownerId, {
    date: dayView.date,
    narrative: aiOut.narrative,
    highlights: aiOut.highlights,
    statsSnapshot: dayView.statsSnapshot,
    generatedByModel: aiOut.model,
    source: params.source ?? 'AI_AGENT',
  });

  return {
    summary: saved,
    cached: false,
    externalService: aiOut.externalService,
    providerName: aiOut.providerName,
  };
}

/**
 * Single canonical validated tool registry shared by Ax LLM (/api/chat) and MCP server (apps/mcp).
 * Intentionally exposes NO direct hard-delete tool — archives/replacements go through PendingAction.
 */
export function buildMyVerseTools(deps: MyVerseToolDeps): AiToolDefinition[] {
  const source = deps.source ?? 'AI_AGENT';

  const registerArchiveExecutors = () => {
    deps.safetyService.registerExecutor('safety.propose_archive', async (action) => {
      const targetId = action.targetId;
      if (!targetId) throw new Error('Missing targetId for archive action');
      switch (action.targetType) {
        case 'TRANSACTION':
          return deps.financeService.archiveTransaction(action.ownerId, targetId, action.source);
        case 'ACCOUNT':
          return deps.financeService.archiveAccount(action.ownerId, targetId, action.source);
        case 'TASK':
          return deps.tasksService.archiveTask(action.ownerId, targetId, action.source);
        case 'REMINDER':
          return deps.tasksService.archiveReminder(action.ownerId, targetId, action.source);
        case 'DOCUMENT':
          return deps.documentsService.archiveDocument(action.ownerId, targetId, action.source);
        case 'ASSET':
          return deps.assetsService.archiveAsset(action.ownerId, targetId, action.source);
        case 'INSURANCE_POLICY':
          return deps.assetsService.archiveInsurancePolicy(action.ownerId, targetId, action.source);
        case 'JOURNAL_ENTRY':
          return deps.journalService.archiveEntry(action.ownerId, targetId, action.source);
        default:
          throw new Error(`Archive executor not supported for ${action.targetType}`);
      }
    });
  };
  registerArchiveExecutors();

  return [
    // --- Finance ---
    {
      name: 'finance.list_transactions',
      domain: 'finance',
      description: 'List transactions with optional date range, type, category, and exact backend sum',
      inputSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, type: { type: 'string' }, limit: { type: 'number' } } },
      execute: (args, ownerId) =>
        deps.financeService.listTransactions(ownerId, listTransactionsQuerySchema.parse(args)),
    },
    {
      name: 'finance.add_transaction',
      domain: 'finance',
      description: 'Add an income or expense in integer minor units (e.g. 45000 = ₹450.00). High-value amounts require confirmation.',
      inputSchema: { type: 'object', required: ['type', 'amountMinor'], properties: { type: { type: 'string' }, amountMinor: { type: 'string' }, currency: { type: 'string' }, categoryName: { type: 'string' }, note: { type: 'string' }, occurredAt: { type: 'string' } } },
      execute: async (args, ownerId) => {
        const parsed = createTransactionSchema.parse(args);
        if (
          deps.safetyService.shouldRequireConfirmation(source, {
            amountMinor: BigInt(parsed.amountMinor),
          })
        ) {
          const pending = await deps.safetyService.proposeAction({
            ownerId,
            source,
            toolName: 'finance.add_transaction',
            targetType: 'TRANSACTION',
            payload: parsed,
            summary: `Confirm ${parsed.type.toLowerCase()} of ${parsed.amountMinor} minor units (${parsed.currency})`,
          });
          return { requiresConfirmation: true, pendingAction: pending };
        }
        return deps.financeService.createTransaction(ownerId, parsed, source);
      },
    },
    {
      name: 'finance.update_transaction',
      domain: 'finance',
      description: 'Update an existing transaction by ID',
      inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, amountMinor: { type: 'string' }, note: { type: 'string' } } },
      execute: (args, ownerId) => {
        const { id, ...rest } = args;
        return deps.financeService.updateTransaction(
          ownerId,
          uuidSchema.parse(id),
          updateTransactionSchema.parse(rest),
          source
        );
      },
    },
    {
      name: 'finance.get_summary',
      domain: 'finance',
      description: 'Get backend-computed monthly finance summary including total outstanding debt',
      inputSchema: { type: 'object', properties: { month: { type: 'string' } } },
      execute: (args, ownerId) =>
        deps.financeService.getMonthSummary(
          ownerId,
          typeof args.month === 'string' ? args.month : undefined
        ),
    },
    {
      name: 'finance.daily_summary',
      domain: 'finance',
      description: 'Get exact daily expense total and category breakdown for a YYYY-MM-DD date (defaults to today IST)',
      inputSchema: { type: 'object', properties: { date: { type: 'string' } } },
      execute: (args, ownerId) =>
        deps.financeService.getDailySummary(
          ownerId,
          args.date ? isoDateSchema.parse(args.date) : undefined
        ),
    },
    {
      name: 'finance.list_debts',
      domain: 'finance',
      description: 'List active debts and exact backend-computed total outstanding debt',
      inputSchema: { type: 'object' },
      execute: (_args, ownerId) => deps.financeService.listDebts(ownerId),
    },
    {
      name: 'finance.add_debt',
      domain: 'finance',
      description: 'Record a new debt with principal and optional due date',
      inputSchema: { type: 'object', required: ['title', 'principalMinor'] },
      execute: (args, ownerId) =>
        deps.financeService.createDebt(ownerId, createDebtSchema.parse(args), source),
    },
    {
      name: 'finance.record_debt_payment',
      domain: 'finance',
      description: 'Atomically record a payment against a debt',
      inputSchema: { type: 'object', required: ['debtId', 'amountMinor'] },
      execute: (args, ownerId) =>
        deps.financeService.recordDebtPayment(ownerId, recordDebtPaymentSchema.parse(args), source),
    },
    {
      name: 'finance.list_recurring',
      domain: 'finance',
      description: 'List recurring financial rules such as salary, bills, and EMIs',
      inputSchema: { type: 'object' },
      execute: (_args, ownerId) => deps.financeService.listRecurringRules(ownerId),
    },
    {
      name: 'finance.add_recurring',
      domain: 'finance',
      description: 'Create a recurring income/expense/debt rule',
      inputSchema: { type: 'object', required: ['title', 'type', 'amountMinor', 'cadence', 'nextDueDate'] },
      execute: (args, ownerId) =>
        deps.financeService.createRecurringRule(ownerId, createRecurringRuleSchema.parse(args), source),
    },

    // --- Tasks & Reminders ---
    {
      name: 'tasks.list',
      domain: 'tasks',
      description: 'List personal tasks',
      inputSchema: { type: 'object', properties: { status: { type: 'string' } } },
      execute: (args, ownerId) =>
        deps.tasksService.listTasks(ownerId, {
          status: args.status === 'OPEN' || args.status === 'DONE' ? args.status : undefined,
        }),
    },
    {
      name: 'tasks.add',
      domain: 'tasks',
      description: 'Create a new task',
      inputSchema: { type: 'object', required: ['title'] },
      execute: (args, ownerId) =>
        deps.tasksService.createTask(ownerId, createTaskSchema.parse(args), source),
    },
    {
      name: 'tasks.update',
      domain: 'tasks',
      description: 'Update an existing task by ID',
      inputSchema: { type: 'object', required: ['id'] },
      execute: (args, ownerId) => {
        const { id, ...rest } = args;
        return deps.tasksService.updateTask(
          ownerId,
          uuidSchema.parse(id),
          updateTaskSchema.parse(rest),
          source
        );
      },
    },
    {
      name: 'tasks.complete',
      domain: 'tasks',
      description: 'Mark a task complete by ID',
      inputSchema: { type: 'object', required: ['id'] },
      execute: (args, ownerId) =>
        deps.tasksService.completeTask(ownerId, uuidSchema.parse(args.id), source),
    },
    {
      name: 'reminders.list_upcoming',
      domain: 'tasks',
      description: 'List overdue and upcoming tasks and reminders in a day window',
      inputSchema: { type: 'object', properties: { days: { type: 'number' } } },
      execute: (args, ownerId) => {
        const q = upcomingWindowQuerySchema.parse(args);
        return deps.tasksService.getUpcoming(ownerId, q.days, q.includeOverdue);
      },
    },
    {
      name: 'reminders.add',
      domain: 'tasks',
      description: 'Create a standalone or entity-linked reminder',
      inputSchema: { type: 'object', required: ['title', 'dueAt'] },
      execute: (args, ownerId) =>
        deps.tasksService.createReminder(ownerId, createReminderSchema.parse(args), source),
    },
    {
      name: 'reminders.complete',
      domain: 'tasks',
      description: 'Complete or advance a reminder by ID',
      inputSchema: { type: 'object', required: ['id'] },
      execute: (args, ownerId) =>
        deps.tasksService.completeReminder(ownerId, uuidSchema.parse(args.id), source),
    },

    // --- Documents ---
    {
      name: 'documents.search',
      domain: 'documents',
      description: 'Search document metadata by keyword, category, or tag',
      inputSchema: { type: 'object', properties: { q: { type: 'string' }, category: { type: 'string' }, tag: { type: 'string' } } },
      execute: (args, ownerId) =>
        deps.documentsService.searchDocuments(ownerId, searchDocumentsQuerySchema.parse(args)),
    },
    {
      name: 'documents.prepare_upload',
      domain: 'documents',
      description: 'Validate document metadata and return a short-lived presigned S3 PUT URL',
      inputSchema: { type: 'object', required: ['title', 'filename', 'category', 'mimeType', 'sizeBytes'] },
      execute: (args, ownerId) =>
        deps.documentsService.prepareUpload(ownerId, prepareDocumentUploadSchema.parse(args), source),
    },
    {
      name: 'documents.confirm_upload',
      domain: 'documents',
      description: 'Confirm upload completion and mark a document ACTIVE',
      inputSchema: { type: 'object', required: ['documentId'] },
      execute: (args, ownerId) =>
        deps.documentsService.confirmUpload(
          ownerId,
          confirmDocumentUploadSchema.parse(args).documentId,
          source
        ),
    },
    {
      name: 'documents.get_download_url',
      domain: 'documents',
      description: 'Get a short-lived private presigned S3 GET download URL',
      inputSchema: { type: 'object', required: ['documentId'] },
      execute: (args, ownerId) =>
        deps.documentsService.getDownloadUrl(ownerId, uuidSchema.parse(args.documentId)),
    },

    // --- Assets & Insurance ---
    {
      name: 'assets.list',
      domain: 'assets',
      description: 'List owned assets',
      inputSchema: { type: 'object' },
      execute: (_args, ownerId) => deps.assetsService.listAssets(ownerId),
    },
    {
      name: 'assets.add',
      domain: 'assets',
      description: 'Register an owned asset',
      inputSchema: { type: 'object', required: ['name', 'category'] },
      execute: (args, ownerId) =>
        deps.assetsService.createAsset(ownerId, createAssetSchema.parse(args), source),
    },
    {
      name: 'assets.add_maintenance',
      domain: 'assets',
      description: 'Log servicing or maintenance against an asset',
      inputSchema: { type: 'object', required: ['assetId', 'title', 'servicedAt'] },
      execute: (args, ownerId) =>
        deps.assetsService.addMaintenanceLog(ownerId, createMaintenanceLogSchema.parse(args), source),
    },
    {
      name: 'insurance.list',
      domain: 'insurance',
      description: 'List active insurance policies',
      inputSchema: { type: 'object' },
      execute: (_args, ownerId) => deps.assetsService.listInsurancePolicies(ownerId),
    },
    {
      name: 'insurance.upsert',
      domain: 'insurance',
      description: 'Create or update an insurance policy with renewal date',
      inputSchema: { type: 'object', required: ['title', 'policyType', 'insurer', 'renewalDate'] },
      execute: (args, ownerId) =>
        deps.assetsService.upsertInsurancePolicy(ownerId, upsertInsurancePolicySchema.parse(args), source),
    },
    {
      name: 'insurance.upcoming_renewals',
      domain: 'insurance',
      description: 'List insurance policies renewing within N days or overdue',
      inputSchema: { type: 'object', properties: { days: { type: 'number' } } },
      execute: (args, ownerId) => {
        const q = upcomingRenewalsQuerySchema.parse(args);
        return deps.assetsService.getUpcomingRenewals(ownerId, q.days, q.includeOverdue);
      },
    },

    // --- Daily Journal / Digital Diary ---
    {
      name: 'journal.add_entry',
      domain: 'journal',
      description: 'Log a daily event, note, reflection, or milestone in the personal diary',
      inputSchema: { type: 'object', required: ['content'] },
      execute: (args, ownerId) =>
        deps.journalService.createEntry(ownerId, createJournalEntrySchema.parse(args), source),
    },
    {
      name: 'journal.list_entries',
      domain: 'journal',
      description: 'List or search diary entries by date range, type, tag, or keyword',
      inputSchema: { type: 'object' },
      execute: (args, ownerId) =>
        deps.journalService.listEntries(ownerId, listJournalEntriesQuerySchema.parse(args)),
    },
    {
      name: 'journal.update_entry',
      domain: 'journal',
      description: 'Update an existing diary entry by ID',
      inputSchema: { type: 'object', required: ['id'] },
      execute: (args, ownerId) => {
        const { id, ...rest } = args;
        return deps.journalService.updateEntry(
          ownerId,
          uuidSchema.parse(id),
          updateJournalEntrySchema.parse(rest),
          source
        );
      },
    },
    {
      name: 'journal.get_day',
      domain: 'journal',
      description: 'Get unified chronological day view with diary entries, exact daily expenses, completed tasks, and saved summary',
      inputSchema: { type: 'object', properties: { date: { type: 'string' } } },
      execute: (args, ownerId) =>
        deps.journalService.getDayView(
          ownerId,
          args.date ? isoDateSchema.parse(args.date) : undefined
        ),
    },
    {
      name: 'journal.generate_daily_summary',
      domain: 'journal',
      description: 'Generate or return cached grounded AI daily summary using exact backend stats',
      inputSchema: { type: 'object', properties: { date: { type: 'string' }, forceRegenerate: { type: 'boolean' } } },
      execute: async (args, ownerId) => {
        const orchestrator = deps.getOrchestrator?.();
        if (!orchestrator) {
          throw new Error('AI summary generator is not configured on this runtime');
        }
        return summarizeDayWithGrounding({
          ownerId,
          date: args.date ? isoDateSchema.parse(args.date) : undefined,
          forceRegenerate: Boolean(args.forceRegenerate),
          journalService: deps.journalService,
          orchestrator,
          source,
          defaultTimeZone: deps.defaultTimeZone,
        });
      },
    },
    {
      name: 'journal.list_summaries',
      domain: 'journal',
      description: 'List saved daily diary summaries',
      inputSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, q: { type: 'string' } } },
      execute: (args, ownerId) =>
        deps.journalService.listSummaries(ownerId, {
          from: args.from ? isoDateSchema.parse(args.from) : undefined,
          to: args.to ? isoDateSchema.parse(args.to) : undefined,
          q: typeof args.q === 'string' ? args.q : undefined,
        }),
    },

    // --- Dashboard & Cross-Domain Search ---
    {
      name: 'dashboard.get_summary',
      domain: 'dashboard',
      description: 'Get zero-LLM dashboard summary of today expenses, month finances, debts, tasks, renewals, and diary status',
      inputSchema: { type: 'object' },
      execute: (_args, ownerId) => deps.dashboardService.getDashboardSummary(ownerId),
    },
    {
      name: 'search.all',
      domain: 'dashboard',
      description: 'Search across finance, tasks, reminders, documents, assets, insurance, and journal',
      inputSchema: { type: 'object', required: ['q'] },
      execute: (args, ownerId) =>
        deps.dashboardService.searchAll(ownerId, crossDomainSearchQuerySchema.parse(args)),
    },

    // --- Safety & Audit (two-step confirmation, NO direct hard delete) ---
    {
      name: 'safety.propose_archive',
      domain: 'safety',
      description: 'Propose archiving a record (creates PendingAction requiring explicit owner confirmation)',
      inputSchema: { type: 'object', required: ['targetType', 'targetId'] },
      execute: async (args, ownerId) => {
        const parsed = proposeArchiveSchema.parse(args);
        const pending = await deps.safetyService.proposeAction({
          ownerId,
          source,
          toolName: 'safety.propose_archive',
          targetType: parsed.targetType,
          targetId: parsed.targetId,
          payload: parsed,
          summary: `Archive ${parsed.targetType} (${parsed.targetId})${parsed.reason ? `: ${parsed.reason}` : ''}`,
        });
        return { requiresConfirmation: true, pendingAction: pending };
      },
    },
    {
      name: 'safety.propose_replace_document',
      domain: 'safety',
      description: 'Propose replacing a stored document (requires explicit owner confirmation)',
      inputSchema: { type: 'object', required: ['documentId', 'newFilename'] },
      execute: async (args, ownerId) => {
        const parsed = proposeReplaceDocumentSchema.parse(args);
        const pending = await deps.safetyService.proposeAction({
          ownerId,
          source,
          toolName: 'safety.propose_replace_document',
          targetType: 'DOCUMENT',
          targetId: parsed.documentId,
          payload: parsed,
          summary: `Replace document ${parsed.documentId} with ${parsed.newFilename}`,
        });
        return { requiresConfirmation: true, pendingAction: pending };
      },
    },
    {
      name: 'safety.list_pending_actions',
      domain: 'safety',
      description: 'List pending confirmation actions',
      inputSchema: { type: 'object' },
      execute: (_args, ownerId) => deps.safetyService.listPendingActions(ownerId, 'PENDING'),
    },
    {
      name: 'safety.confirm_action',
      domain: 'safety',
      description: 'Confirm and execute a pending action by ID',
      inputSchema: { type: 'object', required: ['actionId'] },
      execute: (args, ownerId) =>
        deps.safetyService.confirmAction(ownerId, confirmActionSchema.parse(args).actionId),
    },
    {
      name: 'safety.cancel_action',
      domain: 'safety',
      description: 'Cancel a pending action by ID',
      inputSchema: { type: 'object', required: ['actionId'] },
      execute: (args, ownerId) =>
        deps.safetyService.cancelAction(ownerId, cancelActionSchema.parse(args).actionId),
    },
    {
      name: 'activity.list',
      domain: 'safety',
      description: 'List recent activity history entries',
      inputSchema: { type: 'object', properties: { limit: { type: 'number' } } },
      execute: (args, ownerId) =>
        deps.safetyService.listActivity(
          ownerId,
          typeof args.limit === 'number' ? Math.min(100, Math.max(1, args.limit)) : 25
        ),
    },
    {
      name: 'activity.undo',
      domain: 'safety',
      description: 'Undo a supported recent activity entry by ID',
      inputSchema: { type: 'object', required: ['activityLogId'] },
      execute: (args, ownerId) =>
        deps.safetyService.undoActivity(ownerId, undoActivitySchema.parse(args).activityLogId),
    },
  ];
}
