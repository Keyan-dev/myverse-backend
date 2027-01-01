import type { EntityType } from '@myverse/contracts';
import type { PrismaClient } from '@prisma/client';

export type DocumentRecord = {
  id: string;
  ownerId: string;
  title: string;
  category: string;
  tags: string[];
  s3Key: string;
  mimeType: string;
  sizeBytes: number;
  status: 'PENDING_UPLOAD' | 'ACTIVE';
  linkedType: EntityType | null;
  linkedId: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type DocumentSearchFilter = {
  ownerId: string;
  q?: string;
  category?: string;
  tag?: string;
  includeArchived?: boolean;
  limit?: number;
  offset?: number;
};

export interface DocumentsRepository {
  createDocument(data: {
    id: string;
    ownerId: string;
    title: string;
    category: string;
    tags: string[];
    s3Key: string;
    mimeType: string;
    sizeBytes: number;
    linkedType?: EntityType | null;
    linkedId?: string | null;
  }): Promise<DocumentRecord>;
  findDocumentById(ownerId: string, id: string): Promise<DocumentRecord | null>;
  updateDocument(
    ownerId: string,
    id: string,
    data: Partial<{
      title: string;
      category: string;
      tags: string[];
      s3Key: string;
      status: DocumentRecord['status'];
      linkedType: EntityType | null;
      linkedId: string | null;
      archivedAt: Date | null;
    }>
  ): Promise<DocumentRecord>;
  searchDocuments(filter: DocumentSearchFilter): Promise<DocumentRecord[]>;
}

export function createPrismaDocumentsRepository(prisma: PrismaClient): DocumentsRepository {
  return {
    createDocument: (data) =>
      prisma.document.create({
        data: {
          id: data.id,
          ownerId: data.ownerId,
          title: data.title,
          category: data.category,
          tags: data.tags,
          s3Key: data.s3Key,
          mimeType: data.mimeType,
          sizeBytes: data.sizeBytes,
          status: 'PENDING_UPLOAD',
          linkedType: data.linkedType ?? null,
          linkedId: data.linkedId ?? null,
        },
      }) as Promise<DocumentRecord>,
    findDocumentById: (ownerId, id) =>
      prisma.document.findFirst({ where: { id, ownerId } }) as Promise<DocumentRecord | null>,
    updateDocument: (_ownerId, id, data) =>
      prisma.document.update({ where: { id }, data }) as Promise<DocumentRecord>,
    searchDocuments: (filter) => {
      const term = filter.q?.trim();
      return prisma.document.findMany({
        where: {
          ownerId: filter.ownerId,
          status: 'ACTIVE',
          ...(filter.includeArchived ? {} : { archivedAt: null }),
          ...(filter.category ? { category: filter.category } : {}),
          ...(filter.tag ? { tags: { has: filter.tag } } : {}),
          ...(term
            ? {
                OR: [
                  { title: { contains: term, mode: 'insensitive' } },
                  { category: { contains: term, mode: 'insensitive' } },
                  { tags: { has: term.toLowerCase() } },
                ],
              }
            : {}),
        },
        orderBy: { createdAt: 'desc' },
        ...(filter.limit !== undefined ? { take: filter.limit } : {}),
        ...(filter.offset !== undefined ? { skip: filter.offset } : {}),
      }) as Promise<DocumentRecord[]>;
    },
  };
}
