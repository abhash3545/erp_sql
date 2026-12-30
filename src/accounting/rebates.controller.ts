import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { fmtDate, toDate, today } from '../common/dates';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { JournalService } from './journal.service';

const schemeBody = z.strictObject({
  name: z.string().trim().min(2).max(100), fromDate: z.iso.date(), toDate: z.iso.date(),
  basis: z.enum(['BAGS', 'AMOUNT']), mode: z.enum(['PER_BAG', 'PERCENT']), applies: z.enum(['ALL', 'ABOVE']),
  category: z.enum(['DEALER', 'DISTRIBUTOR', 'FARMER', 'RETAILER']).optional(),
  slabs: z.array(z.strictObject({ threshold: z.number().gt(0).max(999_999_999), value: z.number().gt(0).max(1_000_000) })).min(1).max(10),
});
const settleBody = z.strictObject({ date: z.iso.date(), customerIds: z.array(z.uuid()).max(500).optional() });

type Scheme = { basis: string; mode: string; applies: string; slabs: { threshold: number; value: number }[] };
/** Pure rebate rule, in paise. See docs: the highest slab reached decides the rate. */
export function rebateFor(s: Scheme, bags: number, salesPaise: number): { slab: number | null; rebate: number } {
  const measure = s.basis === 'BAGS' ? bags : salesPaise / 100;
  const slab = [...s.slabs].sort((a, b) => b.threshold - a.threshold).find((x) => measure >= x.threshold);
  if (!slab || bags <= 0 || salesPaise <= 0) return { slab: null, rebate: 0 };
  let paise: number;
  if (s.mode === 'PER_BAG') paise = Math.round(slab.value * 100) * (s.applies === 'ALL' ? bags : Math.max(0, bags - slab.threshold));
  else if (s.applies === 'ALL') paise = Math.round((salesPaise * slab.value) / 100);
  else if (s.basis === 'BAGS') paise = Math.round((salesPaise * Math.max(0, bags - slab.threshold) * slab.value) / (bags * 100));
  else paise = Math.round(Math.max(0, salesPaise - slab.threshold * 100) * slab.value / 100);
  return { slab: slab.threshold, rebate: paise };
}

/** Volume rebates: sold at list price, a customer who crosses the agreed threshold earns a credit, settled once per scheme. */
@Controller('rebates')
export class RebatesController {
  constructor(private readonly prisma: PrismaService, private readonly books: JournalService) {}

  private async scheme(id: string, orgId: string) {
    const s = await this.prisma.rebateScheme.findFirst({ where: { id, organizationId: orgId }, include: { slabs: { orderBy: { threshold: 'asc' } } } });
    if (!s) throw new NotFoundException('Scheme not found');
    return s;
  }
  private shape = (s: Awaited<ReturnType<RebatesController['scheme']>>) => ({ id: s.id, name: s.name, from: fmtDate(s.fromDate), to: fmtDate(s.toDate), basis: s.basis, mode: s.mode, applies: s.applies, category: s.category ?? '', isActive: s.isActive, slabs: s.slabs.map((x) => ({ threshold: Number(x.threshold), value: Number(x.value) })), summary: describe(s) });

  @Get('schemes')
  @Require('pricing', 'view')
  async list(@CurrentUser() me: Principal) {
    return (await this.prisma.rebateScheme.findMany({ where: { organizationId: me.organizationId }, include: { slabs: { orderBy: { threshold: 'asc' } } }, orderBy: { fromDate: 'desc' } })).map((s) => this.shape(s));
  }

  @Post('schemes')
  @Require('pricing', 'create')
  async create(@Body(new ZodPipe(schemeBody)) b: z.infer<typeof schemeBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (b.toDate < b.fromDate) throw new BadRequestException('toDate: cannot be before the start date');
    if (new Set(b.slabs.map((s) => s.threshold)).size !== b.slabs.length) throw new BadRequestException('slabs: two slabs have the same threshold');
    if (b.mode === 'PERCENT' && b.slabs.some((s) => s.value > 100)) throw new BadRequestException('slabs: a percentage cannot be above 100');
    if (b.applies === 'ABOVE' && b.mode === 'PER_BAG' && b.basis === 'AMOUNT') throw new BadRequestException('applies: "only above the threshold" with a per-bag amount needs the threshold in bags');
    if (b.basis === 'BAGS' && b.slabs.some((s) => !Number.isInteger(s.threshold))) throw new BadRequestException('slabs: a bag threshold must be a whole number');
    const { slabs, ...rest } = b;
    const s = await this.prisma.rebateScheme.create({ data: { ...rest, organizationId: me.organizationId, fromDate: toDate(b.fromDate), toDate: toDate(b.toDate), createdBy: me.userId, slabs: { create: slabs } } });
    await audit(this.prisma, { userId: me.userId, action: 'REBATE_SCHEME_CREATED', entity: 'rebate_scheme', entityId: s.id, newValue: b, ip: req.ip });
    return { id: s.id };
  }

  @Patch('schemes/:id')
  @Require('pricing', 'edit')
  async toggle(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(z.strictObject({ isActive: z.boolean() }))) b: { isActive: boolean }, @CurrentUser() me: Principal) {
    await this.scheme(id, me.organizationId);
    await this.prisma.rebateScheme.update({ where: { id }, data: b });
    return { id };
  }

  /** Bags and value per customer for the period, net of credit notes dated in the period. */
  private async figures(s: Awaited<ReturnType<RebatesController['scheme']>>, orgId: string) {
    const rows = await this.prisma.$queryRaw<{ customer_id: string; bags: bigint; paise: bigint }[]>`
      SELECT customer_id, CAST(SUM(bags) AS SIGNED) AS bags, CAST(SUM(paise) AS SIGNED) AS paise FROM (
        SELECT i.customer_id, l.bags, ROUND(l.taxable * 100) AS paise FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id
          WHERE i.status = 'ISSUED' AND i.invoice_date BETWEEN ${s.fromDate} AND ${s.toDate}
        UNION ALL
        SELECT i.customer_id, -cl.bags, -ROUND(cl.taxable * 100) FROM credit_notes n JOIN invoices i ON i.id = n.invoice_id JOIN credit_note_lines cl ON cl.credit_note_id = n.id
          WHERE n.note_date BETWEEN ${s.fromDate} AND ${s.toDate}
      ) x GROUP BY customer_id`;
    const custs = await this.prisma.customer.findMany({ where: { id: { in: rows.map((r) => r.customer_id) }, organizationId: orgId, ...(s.category ? { category: s.category as never } : {}) } });
    const done = new Map((await this.prisma.rebateSettlement.findMany({ where: { schemeId: s.id } })).map((x) => [x.customerId, x]));
    const cfg = { basis: s.basis, mode: s.mode, applies: s.applies, slabs: s.slabs.map((x) => ({ threshold: Number(x.threshold), value: Number(x.value) })) };
    return custs.map((c) => {
      const r = rows.find((x) => x.customer_id === c.id)!; const bags = Number(r.bags), paise = Number(r.paise);
      const calc = rebateFor(cfg, bags, paise); const st = done.get(c.id);
      return { customerId: c.id, code: `C${String(c.number).padStart(6, '0')}`, customer: c.businessName, bags, sales: paise / 100, slab: calc.slab, rebate: (st ? Math.round(Number(st.rebate) * 100) : calc.rebate) / 100, status: st ? 'Settled' : calc.rebate > 0 ? 'To settle' : calc.slab === null ? 'Below threshold' : 'Nothing due' };
    }).sort((a, b) => b.sales - a.sales);
  }

  @Get('schemes/:id/progress')
  @Require('pricing', 'view')
  async progress(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    return this.figures(await this.scheme(id, me.organizationId), me.organizationId);
  }

  @Post('schemes/:id/settle')
  @Require('accounts', 'approve')
  async settle(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(settleBody)) b: z.infer<typeof settleBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    const s = await this.scheme(id, me.organizationId);
    if (b.date < fmtDate(s.toDate)) throw new BadRequestException('date: a rebate can be settled only after the scheme period ends');
    if (b.date > today()) throw new BadRequestException('date: cannot be in the future');
    const todo = (await this.figures(s, me.organizationId)).filter((r) => r.status === 'To settle' && (!b.customerIds || b.customerIds.includes(r.customerId)));
    if (!todo.length) throw new BadRequestException('Nobody has a rebate waiting to be settled');
    return this.prisma.$transaction(async (tx) => {
      const rebateAcc = await this.books.accountId(tx, 'REBATE'), recv = await this.books.accountId(tx, 'RECEIVABLE');
      let total = 0;
      for (const r of todo) {
        // The unique (scheme, customer) key stops a second settlement even under a double click.
        const exists = await tx.rebateSettlement.findUnique({ where: { schemeId_customerId: { schemeId: id, customerId: r.customerId } } });
        if (exists) continue;
        const je = await this.books.post(tx, { type: 'JOURNAL', date: toDate(b.date), narration: `Rebate: ${s.name} (${r.bags} bags)`, userId: me.userId, refType: 'REBATE', refId: id,
          lines: [{ accountId: rebateAcc, debit: r.rebate }, { accountId: recv, customerId: r.customerId, credit: r.rebate, memo: `Rebate ${s.name}` }] });
        await tx.rebateSettlement.create({ data: { schemeId: id, customerId: r.customerId, bags: r.bags, sales: r.sales, rebate: r.rebate, journalEntryId: je.id, createdBy: me.userId } });
        total += Math.round(r.rebate * 100);
      }
      await audit(tx, { userId: me.userId, action: 'REBATE_SETTLED', entity: 'rebate_scheme', entityId: id, newValue: { customers: todo.length, total: total / 100 }, ip: req.ip });
      return { settled: todo.length, total: total / 100 };
    });
  }
}

function describe(s: { basis: string; mode: string; applies: string; slabs: { threshold: unknown; value: unknown }[] }) {
  const unit = s.basis === 'BAGS' ? 'bags' : 'rupees';
  return s.slabs.map((x) => `${Number(x.threshold).toLocaleString('en-IN')} ${unit}: ${s.mode === 'PER_BAG' ? `Rs ${Number(x.value)} per bag` : `${Number(x.value)}%`}`).join('; ') + (s.applies === 'ALL' ? ', on all sales once reached' : ', only on what is above the threshold');
}
