import { PrismaClient } from '@prisma/client';

const DEFAULT_CATEGORIES = [
  // Income
  { name: 'Salary', kind: 'INCOME', color: '#10B981' },
  { name: 'Freelance', kind: 'INCOME', color: '#06B6D4' },
  { name: 'Refund', kind: 'INCOME', color: '#3B82F6' },
  { name: 'Other Income', kind: 'INCOME', color: '#64748B' },
  // Expense
  { name: 'Food', kind: 'EXPENSE', color: '#F97316' },
  { name: 'Groceries', kind: 'EXPENSE', color: '#84CC16' },
  { name: 'Transport', kind: 'EXPENSE', color: '#EAB308' },
  { name: 'Fuel', kind: 'EXPENSE', color: '#D97706' },
  { name: 'Bills & Utilities', kind: 'EXPENSE', color: '#EF4444' },
  { name: 'Rent', kind: 'EXPENSE', color: '#DC2626' },
  { name: 'Healthcare', kind: 'EXPENSE', color: '#EC4899' },
  { name: 'Shopping', kind: 'EXPENSE', color: '#A855F7' },
  { name: 'Entertainment', kind: 'EXPENSE', color: '#8B5CF6' },
  { name: 'Learning', kind: 'EXPENSE', color: '#6366F1' },
  { name: 'Insurance', kind: 'EXPENSE', color: '#0EA5E9' },
  { name: 'Maintenance', kind: 'EXPENSE', color: '#14B8A6' },
  { name: 'Other Expense', kind: 'EXPENSE', color: '#64748B' },
];

async function main() {
  const email = process.env.OWNER_EMAIL?.trim().toLowerCase();
  if (!email) {
    throw new Error('OWNER_EMAIL environment variable is required to run seed.');
  }

  const displayName = process.env.OWNER_DISPLAY_NAME?.trim() || 'Owner';
  const defaultCurrency = (process.env.DEFAULT_CURRENCY?.trim() || 'INR').toUpperCase();
  const timezone = process.env.OWNER_TIMEZONE?.trim() || 'Asia/Kolkata';

  const prisma = new PrismaClient();
  try {
    const owner = await prisma.ownerUser.upsert({
      where: { email },
      update: {
        displayName,
        defaultCurrency,
        timezone,
      },
      create: {
        email,
        displayName,
        defaultCurrency,
        timezone,
      },
    });

    for (const cat of DEFAULT_CATEGORIES) {
      await prisma.category.upsert({
        where: {
          ownerId_name_kind: {
            ownerId: owner.id,
            name: cat.name,
            kind: cat.kind,
          },
        },
        update: {
          color: cat.color,
          archivedAt: null,
        },
        create: {
          ownerId: owner.id,
          name: cat.name,
          kind: cat.kind,
          color: cat.color,
        },
      });
    }

    console.log(`Seed complete: owner ensured, ${DEFAULT_CATEGORIES.length} default categories upserted.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Seed failed:', err.message);
  process.exit(1);
});
