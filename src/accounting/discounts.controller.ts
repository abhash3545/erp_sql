import { BadRequestException, Body, Controller, Get, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { toDate, today } from '../common/dates';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { JournalService } from './journal.service';

const body = z.strictObject({
  customerId: z.uuid(), date: z.iso.date(), amount: z.coerce.number().gt(0).max(1_000_000_000).refine((v) => Math.round(v * 100) / 100 === v, 'at most 2 decimals'),
  invoiceId: z.uuid().optional(), reason: z.string().trim().min(3, 'Please give the reason').max(300),
});

/** Discount allowed to a customer after the sale: Dr Sales rebates, Cr customer. The invoice itself never changes. */
@Controller('discounts')
export class DiscountsController {
  constructor(private readonly prisma: PrismaService, private readonly books: JournalService) {}

  @Get()
  @Require('accounts', 'view')
  async list(@CurrentUser() me: Principal) {
    const rows = await this.prisma.journalEntry.findMany({ where: { refType: 'DISCOUNT', financialYear: { organizationId: me.organizationId } }, include: { lines: true }, orderBy: { entryDate: 'desc' }, take: 300 });
    const ids = rows.flatMap((r) => r.lines.flatMap((l) => (l.customerId ? [l.customerId] : [])));
    const cs = new Map((await this.prisma.customer.findMany({ where: { id: { in: ids } }, select: { id: true, businessName: true } })).map((c) => [c.id, c.businessName]));
    const inv = new Map((await this.prisma.invoice.findMany({ where: { id: { in: rows.flatMap((r) => (r.refId ? [r.refId] : [])) } }, select: { id: true, number: true } })).map((i) => [i.id, i.number]));
    return rows.map((r) => { const l = r.lines.find((x) => x.customerId); return { id: r.id, voucher: r.number, date: r.entryDate.toISOString().slice(0, 10), customer: cs.get(l?.customerId ?? '') ?? '', invoice: r.refId ? inv.get(r.refId) ?? '' : '', amount: Number(l?.credit ?? 0), reason: r.narration.replace(/^Discount allowed: /, '') }; });
  }

  @Post()
  @Require('accounts', 'approve')
  create(@Body(new ZodPipe(body)) b: z.infer<typeof body>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (b.date > today()) throw new BadRequestException('date: cannot be in the future');
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.customer.findFirst({ where: { id: b.customerId, organizationId: me.organizationId } });
      if (!c) throw new BadRequestException('customerId: unknown customer');
      if (b.invoiceId && !(await tx.invoice.findFirst({ where: { id: b.invoiceId, customerId: c.id, status: 'ISSUED' } }))) throw new BadRequestException('invoiceId: choose an issued invoice of this customer');
      const owed = (await this.books.outstanding(tx as never, toDate(b.date), [c.id])).get(c.id)?.balance ?? 0;
      if (Math.round(b.amount * 100) > Math.round(owed * 100)) throw new BadRequestException(`amount: the customer owes only ₹${owed.toFixed(2)}, so the discount cannot be more than that`);
      const e = await this.books.post(tx, { type: 'JOURNAL', date: toDate(b.date), narration: `Discount allowed: ${b.reason}`, userId: me.userId, refType: 'DISCOUNT', refId: b.invoiceId,
        lines: [{ accountId: await this.books.accountId(tx, 'REBATE'), debit: b.amount }, { accountId: await this.books.accountId(tx, 'RECEIVABLE'), customerId: c.id, credit: b.amount, memo: 'Discount allowed' }] });
      await audit(tx, { userId: me.userId, action: 'DISCOUNT_ALLOWED', entity: 'journal_entry', entityId: e.id, newValue: b, ip: req.ip });
      return { voucher: e.number };
    });
  }
}
