import type { Contact } from '@prisma/client';
import { db } from './db';

const windowMs = 24 * 60 * 60 * 1000;

type ExperimentContact = Pick<Contact, 'id' | 'name' | 'phone' | 'consent' | 'consentStatus'> & {
  lastInboundAt: Date | null;
};

export async function experimentRecipients(now = new Date()) {
  // Prisma stores createdAt as a UTC timestamp without a time zone.
  const latest = now.toISOString().slice(0, -1);
  const earliest = new Date(now.getTime() - windowMs).toISOString().slice(0, -1);
  // Older delivery receipts stored the Meta code at the start of the error text.
  const rows = await db.$queryRaw<ExperimentContact[]>`
    WITH experiment_failures AS (
      SELECT DISTINCT ON (phone) phone, id, "createdAt"
      FROM "Message"
      WHERE direction = 'OUT' AND status = 'failed'
        AND ("errorCode" = '130472' OR ("errorCode" IS NULL AND error ~ '^(Meta )?130472([[:space:]:]|$)'))
      ORDER BY phone, "createdAt" DESC, id DESC
    )
    SELECT c.id, c.name, c.phone, c.consent, c."consentStatus", inbound."createdAt" AS "lastInboundAt"
    FROM experiment_failures f
    JOIN "Contact" c ON c.phone = f.phone
    LEFT JOIN LATERAL (
      SELECT "createdAt"
      FROM "Message"
      WHERE phone = f.phone AND direction = 'IN' AND status = 'received' AND "metaId" IS NOT NULL
        AND "createdAt" > ${earliest}::timestamp AND "createdAt" <= ${latest}::timestamp
      ORDER BY "createdAt" DESC
      LIMIT 1
    ) inbound ON true
    WHERE NOT EXISTS (
      SELECT 1 FROM "Message" newer
      WHERE newer.phone = f.phone AND newer.direction = 'OUT'
        AND (newer."createdAt", newer.id) > (f."createdAt", f.id)
    )
  `;
  return rows.map(({ lastInboundAt, ...contact }) => ({
    ...contact,
    windowExpiresAt: lastInboundAt ? lastInboundAt.getTime() + windowMs : null,
  }));
}
