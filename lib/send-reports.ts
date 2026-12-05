import { db } from '@/lib/db';
import type { SendRun } from '@prisma/client';

export type SendReport = Omit<SendRun, 'createdAt' | 'finishedAt'> & {
  createdAt: string;
  finishedAt: string | null;
  delivered: number;
  read: number;
  awaiting: number;
  unconfirmed: number;
  unsubmitted: number;
  failed: number;
  failures: { code: string | null; count: number }[];
};

export async function sendReports(id?: string, campaignNumber?: number) {
  const runs = await db.sendRun.findMany({
    where: { id, campaignNumber },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: id ? 1 : 30,
  });
  if (!runs.length) return [];

  const totals = await db.message.groupBy({
    by: ['sendRunId', 'status', 'errorCode'],
    where: { sendRunId: { in: runs.map(run => run.id) } },
    _count: { _all: true },
  });
  const reports = new Map<string, SendReport>(runs.map(run => [run.id, {
    ...run,
    createdAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
    delivered: 0, read: 0, awaiting: 0, unconfirmed: 0, unsubmitted: run.eligible, failed: 0, failures: [],
  }]));

  for (const row of totals) {
    const report = reports.get(row.sendRunId!);
    if (!report) continue;
    const count = row._count._all;
    report.unsubmitted -= count;
    switch (row.status) {
      case 'read':
        report.read += count;
        report.delivered += count;
        break;
      case 'delivered':
        report.delivered += count;
        break;
      case 'failed':
        report.failed += count;
        report.failures.push({ code: row.errorCode, count });
        break;
      case 'unknown':
        report.unconfirmed += count;
        break;
      default:
        report.awaiting += count;
    }
  }
  for (const report of reports.values()) {
    report.failures.sort((a, b) => b.count - a.count || (a.code ?? '').localeCompare(b.code ?? ''));
  }
  return [...reports.values()];
}
