import type { Prisma } from '@prisma/client';

export const UNREACHABLE_GROUP_KEY = 'WHATSAPP_UNREACHABLE';
export const UNDELIVERABLE_CODE = '131026';

export async function recordReachability(
  tx: Prisma.TransactionClient, phone: string, reachable: boolean, occurredAt: Date,
) {
  // Meta timestamps have second precision. Delivery or inbound activity wins a tie.
  const timestamp = new Date(Math.floor(occurredAt.getTime() / 1000) * 1000);
  const contacts = await tx.contact.updateManyAndReturn({
    where: {
      phone,
      OR: [
        { whatsappReachabilityAt: null },
        { whatsappReachabilityAt: { lt: timestamp } },
        ...(reachable ? [{ whatsappReachabilityAt: timestamp, whatsappReachable: false }] : []),
      ],
    },
    data: { whatsappReachable: reachable, whatsappReachabilityAt: timestamp },
    select: { id: true },
  });
  if (!contacts.length) return;

  const { id: groupId } = await tx.contactGroup.findUniqueOrThrow({
    where: { systemKey: UNREACHABLE_GROUP_KEY },
    select: { id: true },
  });
  const contactId = contacts[0].id;
  if (reachable) {
    await tx.contactGroupMembership.deleteMany({ where: { contactId, groupId } });
  } else {
    await tx.contactGroupMembership.createMany({ data: [{ contactId, groupId }], skipDuplicates: true });
  }
}
