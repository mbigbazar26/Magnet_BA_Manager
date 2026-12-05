import { Prisma } from '@prisma/client';
import { db } from './db';
import { DeskError } from './meta';

export function campaignNumber(raw: unknown) {
  const number = typeof raw === 'string' && /^\d{1,10}$/.test(raw) ? Number(raw) : raw;
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > 2147483647) {
    throw new DeskError('Enter a valid campaign number.');
  }
  return number;
}

export async function campaignForTemplate(raw: unknown, templateId: string, client: Prisma.TransactionClient = db): Promise<number | 'new' | null> {
  if (raw == null || raw === 'new') return raw === 'new' ? 'new' : null;
  if (raw === 'auto') {
    const latest = await client.campaign.findFirst({
      where: { templateId }, orderBy: { number: 'desc' }, select: { number: true },
    });
    return latest?.number ?? 'new';
  }
  const number = campaignNumber(raw);
  const existing = await client.campaign.findUnique({ where: { number, templateId }, select: { number: true } });
  if (!existing) throw new DeskError('Choose a campaign for this message template.', 409);
  return number;
}

export async function lockCampaignTemplate(tx: Prisma.TransactionClient, choice: unknown, templateId: string) {
  if (choice === 'auto' || choice === 'new') {
    // Serialize campaign selection and creation for concurrent sends of this template.
    await tx.$queryRaw`SELECT id FROM "Template" WHERE id = ${templateId} FOR UPDATE`;
  }
}

export function campaignRelation(campaign: number | 'new' | null, templateId: string): Prisma.CampaignCreateNestedOneWithoutSendsInput | undefined {
  if (campaign === 'new') return { create: { template: { connect: { id: templateId } } } };
  if (campaign !== null) return { connect: { number: campaign, templateId } };
}

export function listCampaigns(templateId: string) {
  return db.campaign.findMany({
    where: { templateId },
    select: { number: true, createdAt: true },
    orderBy: { number: 'desc' },
  });
}

export class CampaignRecipientExists extends DeskError {
  constructor() {
    super('This phone number already has a send attempt for the selected campaign.', 409);
  }
}

export function isCampaignRecipientConflict(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  const fields = error.meta?.target;
  return Array.isArray(fields) && fields.includes('campaignNumber') && fields.includes('phone');
}
