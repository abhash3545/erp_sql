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
  customerId: z.uuid().optional(), supplierId: z.uuid().optional(), date: z.iso.date(),
  amount: z.coerce.number().gt(0).max(1_000_000_000).refine((v) => Math.round(v * 100) / 100 === v, 'at most 2 decimals').optional(),
  full: z.boolean().optional(), reason: z.string().trim().min(3, 'Please give the reason').max(300),
}).refine((b) => !!b.customerId !== !!b.supplierId, 'Choose either a customer or a supplier');

/**
 * Writes off what a customer still owes (Dr Balances written off, Cr customer) or what we still owe a supplier
 * (Dr supplier, Cr Balances written back). Invoices and bills are not changed; only the ledger balance is cleared.
 */
@Controller('write-offs')
export class WriteOffsController {
  constructor(private readonly prisma: PrismaService, private readonly books: JournalService) {}

  @Get()
  @Require('accounts', 'view')
  async list(@CurrentUser() me: Principal) {
    const rows = await this.prisma.journalEntry.findMany({ where: { refType: 'WRITE_OFF', financialYear: { organizationId: me.organizationId } }, include: { lines: { include: { customer: true, supplier: true } }, reversedBy: true }, orderBy: { entryDate: 'desc' }, take: 300 });
    return rows.map((r) => { const l = r.lines.find((x) => x.customerId || x.supplierId); return { id: r.id, voucher: r.number, date: r.entryDate.toISOString().slice(0, 10), party: l?.customer?.businessName ?? l?.supplier?.name ?? '', kind: l?.customerId ? 'Customer' : 'Supplier', amount: l ? Number(l.credit) + Number(l.debit) : 0, reason: r.narration.replace(/^[^:]*: /, ''), status: r.reversedBy ? 'Reversed' : 'Posted' }; });
  }

  @Post()
  @Require('accounts', 'approve')
  create(@Body(new ZodPipe(body)) b: z.infer<typeof body>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (b.date > today()) throw new BadRequestException('date: cannot be in the future');
    return this.prisma.$transaction(async (tx) => {
      let owed = 0; let name = '';
      if (b.customerId) {
        const c = await tx.customer.findFirst({ where: { id: b.customerId, organizationId: me.organizationId } });
        if (!c) throw new BadRequestException('customerId: unknown customer');
        owed = (await this.books.outstanding(tx as never, toDate(b.date), [c.id])).get(c.id)?.balance ?? 0; name = c.businessName;
      } else {
        const s = await tx.supplier.findFirst({ where: { id: b.supplierId!, organizationId: me.organizationId } });
        if (!s) throw new BadRequestException('supplierId: unknown supplier');
        owed = (await this.books.payables(tx as never, toDate(b.date), [s.id])).get(s.id)?.balance ?? 0; name = s.name;
      }
      const amount = b.full || b.amount === undefined ? owed : b.amount;
      if (!(amount > 0)) throw new BadRequestException('There is no balance to write off');
      if (Math.round(amount * 100) > Math.round(owed * 100)) throw new BadRequestException(`amount: only ₹${owed.toFixed(2)} is outstanding, so you cannot write off more than that`);
      const lines = b.customerId
        ? [{ accountId: await this.books.accountId(tx, 'WRITE_OFF'), debit: amount }, { accountId: await this.books.accountId(tx, 'RECEIVABLE'), customerId: b.customerId, credit: amount, memo: 'Written off' }]
        : [{ accountId: await this.books.accountId(tx, 'PAYABLE'), supplierId: b.supplierId, debit: amount, memo: 'Written back' }, { accountId: await this.books.accountId(tx, 'WRITE_BACK'), credit: amount }];
      const e = await this.books.post(tx, { type: 'JOURNAL', date: toDate(b.date), narration: `Balance written off, ${name}: ${b.reason}`, userId: me.userId, refType: 'WRITE_OFF', lines });
      await audit(tx, { userId: me.userId, action: 'BALANCE_WRITE_OFF', entity: 'journal_entry', entityId: e.id, newValue: { ...b, amount, party: name }, ip: req.ip });
      return { voucher: e.number, amount };
    });
  }
}
