import { PrismaClient } from '@prisma/client';

// Automatically resolve Vercel/Supabase PostgreSQL env vars when DATABASE_URL is not explicitly set
if (!process.env.DATABASE_URL) {
  const fallbackDbUrl =
    process.env.POSTGRES_PRISMA_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_URL_NON_POOLING;
  if (fallbackDbUrl) {
    process.env.DATABASE_URL = fallbackDbUrl;
  }
}

const globalForPrisma = global as unknown as { prisma: PrismaClient };

export const prisma =
  globalForPrisma.prisma ||
  new PrismaClient({
    log: process.env.NODE_ENV === 'production' ? ['error'] : ['query', 'info', 'warn', 'error'],
  });

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;
