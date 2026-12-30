import type { OrderStatus, Prisma } from '@prisma/client';

/** The order's status follows its lines: nothing out, some out, or everything out. */
export async function syncOrderStatus(tx: Prisma.TransactionClient, orderId: string) {
  const o = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true } });
  const out = o.lines.reduce((s, l) => s + l.dispatchedBags, 0);
  const all = o.lines.every((l) => l.dispatchedBags === l.bags);
  const next: OrderStatus = out === 0 ? 'ASSIGNED' : all ? 'DISPATCHED' : 'PARTIALLY_DISPATCHED';
  if (next !== o.status && ['ASSIGNED', 'PARTIALLY_DISPATCHED', 'DISPATCHED'].includes(o.status)) await tx.order.update({ where: { id: orderId }, data: { status: next } });
  return next;
}
