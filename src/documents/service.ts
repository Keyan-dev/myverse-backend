import { randomUUID } from 'node:crypto';
import type {
  ActorSource,
  PrepareDocumentUpload,
  SearchDocumentsQuery,
  UpdateDocument,
} from '@myverse/contracts';
import { conflict, notFound } from '../errors.js';
import type { SafetyService } from '../safety/service.js';
import type { DocumentRecord, DocumentsRepository } from './repository.js';
import { type S3Presigner, sanitizeFilename } from './s3.js';

export type DocumentsServiceConfig = {
  uploadUrlTtlSeconds?: number;
  downloadUrlTtlSeconds?: number;
  now?: () => Date;
};

export class DocumentsService {
  private readonly uploadUrlTtlSeconds: number;
  private readonly downloadUrlTtlSeconds: number;
  private readonly now: () => Date;

  constructor(
    private readonly repo: DocumentsRepository,
    private readonly s3: S3Presigner,
    private readonly safetyService: SafetyService,
    config: DocumentsServiceConfig = {}
  ) {
    this.uploadUrlTtlSeconds = config.uploadUrlTtlSeconds ?? 300;
    this.downloadUrlTtlSeconds = config.downloadUrlTtlSeconds ?? 300;
    this.now = config.now ?? (() => new Date());

    this.safetyService.registerUndoHandler('DOCUMENT', async (entry) => {
      if (entry.action === 'ARCHIVE') {
        const restored = await this.repo.updateDocument(entry.ownerId, entry.entityId, {
          archivedAt: null,
        });
        return { restoredState: this.toDto(restored) };
      }
      if (entry.action === 'CREATE') {
        const archived = await this.repo.updateDocument(entry.ownerId, entry.entityId, {
          archivedAt: this.now(),
        });
        return { restoredState: this.toDto(archived) };
      }
      throw conflict(`Undo not supported for document action "${entry.action}"`);
    });
  }

  async prepareUpload(
    ownerId: string,
    input: PrepareDocumentUpload,
    source: ActorSource = 'MANUAL'
  ) {
    const id = randomUUID();
    const safeName = sanitizeFilename(input.filename);
    const s3Key = `vault/${ownerId}/${id}-${safeName}`;

    const presigned = await this.s3.presignPutObject({
      key: s3Key,
      contentType: input.mimeType,
      expiresInSeconds: this.uploadUrlTtlSeconds,
    });

    const created = await this.repo.createDocument({
      id,
      ownerId,
      title: input.title,
      category: input.category,
      tags: [...new Set(input.tags)],
      s3Key,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      linkedType: input.linkedType ?? null,
      linkedId: input.linkedId ?? null,
    });

    const dto = this.toDto(created);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'PREPARE_UPLOAD',
      entityType: 'DOCUMENT',
      entityId: created.id,
      after: dto,
    });

    return {
      document: dto,
      upload: {
        method: 'PUT' as const,
        url: presigned.url,
        expiresInSeconds: presigned.expiresInSeconds,
        requiredHeaders: {
          'Content-Type': input.mimeType,
        },
      },
    };
  }

  async confirmUpload(ownerId: string, documentId: string, source: ActorSource = 'MANUAL') {
    const existing = await this.repo.findDocumentById(ownerId, documentId);
    if (!existing) throw notFound('Document not found');
    if (existing.status === 'ACTIVE') {
      return this.toDto(existing);
    }

    const updated = await this.repo.updateDocument(ownerId, documentId, { status: 'ACTIVE' });
    const dto = this.toDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'CREATE',
      entityType: 'DOCUMENT',
      entityId: documentId,
      before: this.toDto(existing),
      after: dto,
    });
    return dto;
  }

  async getDownloadUrl(ownerId: string, documentId: string) {
    const existing = await this.repo.findDocumentById(ownerId, documentId);
    if (!existing || existing.archivedAt !== null) throw notFound('Document not found');
    if (existing.status !== 'ACTIVE') {
      throw conflict('Document upload has not been confirmed yet');
    }

    const presigned = await this.s3.presignGetObject({
      key: existing.s3Key,
      downloadFilename: `${existing.title}`,
      expiresInSeconds: this.downloadUrlTtlSeconds,
    });

    return {
      documentId: existing.id,
      url: presigned.url,
      expiresInSeconds: presigned.expiresInSeconds,
    };
  }

  async updateDocument(
    ownerId: string,
    documentId: string,
    input: UpdateDocument,
    source: ActorSource = 'MANUAL'
  ) {
    const existing = await this.repo.findDocumentById(ownerId, documentId);
    if (!existing) throw notFound('Document not found');

    const updated = await this.repo.updateDocument(ownerId, documentId, {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.category !== undefined ? { category: input.category } : {}),
      ...(input.tags !== undefined ? { tags: [...new Set(input.tags)] } : {}),
      ...(input.linkedType !== undefined ? { linkedType: input.linkedType } : {}),
      ...(input.linkedId !== undefined ? { linkedId: input.linkedId } : {}),
    });
    const dto = this.toDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'UPDATE',
      entityType: 'DOCUMENT',
      entityId: documentId,
      before: this.toDto(existing),
      after: dto,
    });
    return dto;
  }

  async searchDocuments(ownerId: string, query: SearchDocumentsQuery) {
    const rows = await this.repo.searchDocuments({
      ownerId,
      q: query.q,
      category: query.category,
      tag: query.tag,
      includeArchived: query.includeArchived,
      limit: query.limit,
      offset: query.offset,
    });
    return rows.map((row) => this.toDto(row));
  }

  async archiveDocument(ownerId: string, documentId: string, source: ActorSource = 'MANUAL') {
    const existing = await this.repo.findDocumentById(ownerId, documentId);
    if (!existing) throw notFound('Document not found');
    const updated = await this.repo.updateDocument(ownerId, documentId, { archivedAt: this.now() });
    const dto = this.toDto(updated);
    await this.safetyService.recordActivity({
      ownerId,
      source,
      action: 'ARCHIVE',
      entityType: 'DOCUMENT',
      entityId: documentId,
      before: this.toDto(existing),
      after: dto,
    });
    return dto;
  }

  private toDto(row: DocumentRecord) {
    return {
      id: row.id,
      title: row.title,
      category: row.category,
      tags: row.tags,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      status: row.status,
      linkedType: row.linkedType,
      linkedId: row.linkedId,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
