import { BadRequestException, Body, Controller, ForbiddenException, Get, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { JournalService, paise } from '../accounting/journal.service';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { fmtDate, toDate, today } from '../common/dates';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { manualCosts } from './sales-tools.controller';
import { r2 } from '../common/util';

const d = fmtDate;

const range = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() });
const dayQ = z.object({ date: z.iso.date().optional(), locationId: z.uuid().optional() });
const closeBody = z.strictObject({ locationId: z.uuid().optional(), date: z.iso.date(), countedCash: z.coerce.number().min(0).max(1_000_000_000).multipleOf(0.01), note: z.string().trim().max(300).optional() });

/** Outlet daily closing, profit analysis, reminder links and the owner's daily summary. */
@Controller()
export class InsightsController {
  constructor(private readonly prisma: PrismaService, private readonly books: JournalService) {}

  // ───────── Outlet daily closing ─────────
  private loc(me: Principal, id?: string) {
    if (me.role === 'Outlet Manager') { if (id && id !== me.locationId) throw new ForbiddenException('You can only work on your own outlet'); return me.locationId ?? null; }
    return id ?? null;
  }

  private async cashFigures(locationId: string, date: string) {
    const accs = await this.prisma.account.findMany({ where: { isCash: true, locationId }, select: { id: true } });
    const ids = accs.map((a) => a.id); const day = toDate(date);
    const before = await this.prisma.journalLine.aggregate({ where: { accountId: { in: ids }, entry: { entryDate: { lt: day } } }, _sum: { debit: true, credit: true } });
    const that = await this.prisma.journalLine.aggregate({ where: { accountId: { in: ids }, entry: { entryDate: day } }, _sum: { debit: true, credit: true } });
    const sales = await this.prisma.invoice.aggregate({ where: { locationId, status: 'ISSUED', invoiceDate: day }, _sum: { total: true }, _count: true });
    const opening = (paise(before._sum.debit ?? 0) - paise(before._sum.credit ?? 0)) / 100;
    const cashIn = paise(that._sum.debit ?? 0) / 100, cashOut = paise(that._sum.credit ?? 0) / 100;
    return { hasCashAccount: ids.length > 0, opening, cashIn, cashOut, expected: r2(opening + cashIn - cashOut), salesTotal: Number(sales._sum.total ?? 0), invoices: sales._count };
  }

  @Get('outlets/closing')
  @Require('outlets', 'view')
  async closing(@Query(new ZodPipe(dayQ)) q: z.infer<typeof dayQ>, @CurrentUser() me: Principal) {
    const locationId = this.loc(me, q.locationId);
    if (!locationId) throw new BadRequestException('locationId: choose an outlet');
    const date = q.date ?? today();
    const f = await this.cashFigures(locationId, date);
    const done = await this.prisma.outletClosing.findUnique({ where: { locationId_closingDate: { locationId, closingDate: toDate(date) } } });
    return { date, ...f, closed: done ? { counted: Number(done.countedCash), difference: Number(done.difference), note: done.note ?? '' } : null };
  }

  @Post('outlets/closing')
  @Require('accounts', 'create')
  async close(@Body(new ZodPipe(closeBody)) b: z.infer<typeof closeBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    const locationId = this.loc(me, b.locationId);
    if (!locationId) throw new BadRequestException('locationId: choose an outlet');
    if (b.date > today()) throw new BadRequestException('date: cannot be in the future');
    const f = await this.cashFigures(locationId, b.date);
    if (!f.hasCashAccount) throw new BadRequestException('This outlet has no cash account yet');
    const diff = r2(b.countedCash - f.expected);
    if (diff !== 0 && !b.note) throw new BadRequestException('note: the cash does not match the books, please explain the difference');
    try {
      const c = await this.prisma.outletClosing.create({ data: { locationId, closingDate: toDate(b.date), openingCash: f.opening, cashIn: f.cashIn, cashOut: f.cashOut, expectedCash: f.expected, countedCash: b.countedCash, difference: diff, salesTotal: f.salesTotal, note: b.note ?? null, closedBy: me.userId } });
      await audit(this.prisma, { userId: me.userId, action: 'OUTLET_CLOSING', entity: 'outlet_closing', entityId: c.id, newValue: { ...b, expected: f.expected, difference: diff }, ip: req.ip });
      return { id: c.id, expected: f.expected, difference: diff };
    } catch (e) { if ((e as { code?: string }).code === 'P2002') throw new BadRequestException('This day is already closed for the outlet'); throw e; }
  }

  @Get('outlets/closings')
  @Require('outlets', 'view')
  async closings(@CurrentUser() me: Principal) {
    const own = me.role === 'Outlet Manager' ? (me.locationId ?? '00000000-0000-0000-0000-000000000000') : undefined;
    const rows = await this.prisma.outletClosing.findMany({ where: own ? { locationId: own } : {}, orderBy: { closingDate: 'desc' }, take: 200 });
    const locs = new Map((await this.prisma.location.findMany({ select: { id: true, name: true } })).map((l) => [l.id, l.name]));
    return rows.map((c) => ({ id: c.id, date: d(c.closingDate), outlet: locs.get(c.locationId) ?? '', opening: Number(c.openingCash), cashIn: Number(c.cashIn), cashOut: Number(c.cashOut), expected: Number(c.expectedCash), counted: Number(c.countedCash), difference: Number(c.difference), sales: Number(c.salesTotal), note: c.note ?? '' }));
  }

  // ───────── Profit by customer / product / executive ─────────
  @Get('reports/profit-by')
  @Require('reports', 'view')
  async profitBy(@Query(new ZodPipe(range.extend({ by: z.enum(['customer', 'product', 'executive']) }))) q: { by: 'customer' | 'product' | 'executive'; from?: string; to?: string }, @CurrentUser() me: Principal) {
    if (!me.isOwner && !['Sales Head', 'Accounts Manager', 'Accountant'].includes(me.role)) throw new ForbiddenException('No access');
    const from = toDate(q.from ?? `${today().slice(0, 8)}01`), to = toDate(q.to ?? today());
    const lines = await this.prisma.invoiceLine.findMany({ where: { invoice: { customer: { organizationId: me.organizationId }, status: 'ISSUED', invoiceDate: { gte: from, lte: to } } },
      select: { productId: true, bags: true, taxable: true, product: { select: { sku: true, name: true } }, invoice: { select: { invoiceDate: true, customerId: true, customerName: true, customer: { select: { assignedExecutive: { select: { id: true, name: true } } } } } } } });
    const cn = await this.prisma.creditNoteLine.findMany({ where: { creditNote: { noteDate: { gte: from, lte: to }, invoice: { customer: { organizationId: me.organizationId } } } },
      select: { bags: true, taxable: true, invoiceLine: { select: { productId: true, product: { select: { sku: true, name: true } } } }, creditNote: { select: { invoice: { select: { customerId: true, customerName: true, customer: { select: { assignedExecutive: { select: { id: true, name: true } } } } } } } } } });
    const avg = new Map<string, number | null>();
    for (const id of new Set(lines.map((l) => l.productId))) avg.set(id, await this.books.avgCost(this.prisma as never, id));
    const manual = await manualCosts(this.prisma, me.organizationId, [...avg.keys()]);
    const costOn = (pid: string, on: Date) => manual(pid, on) ?? avg.get(pid) ?? null;
    const key = (inv: { customerId: string; customerName: string; customer: { assignedExecutive: { id: string; name: string } | null } }, p: { id: string; label: string }) =>
      q.by === 'customer' ? { id: inv.customerId, label: inv.customerName } : q.by === 'product' ? p : { id: inv.customer.assignedExecutive?.id ?? 'none', label: inv.customer.assignedExecutive?.name ?? 'No executive' };
    const m = new Map<string, { label: string; bags: number; revenue: number; cost: number; unknown: boolean }>();
    const get = (k: { id: string; label: string }) => { const r = m.get(k.id) ?? { label: k.label, bags: 0, revenue: 0, cost: 0, unknown: false }; m.set(k.id, r); return r; };
    for (const l of lines) { const r = get(key(l.invoice, { id: l.productId, label: `${l.product.sku} ${l.product.name}` })); const c = costOn(l.productId, l.invoice.invoiceDate); r.bags += l.bags; r.revenue += paise(l.taxable); if (c == null) r.unknown = true; else r.cost += Math.round(c * 100) * l.bags; }
    for (const l of cn) { const pid = l.invoiceLine.productId; const r = get(key(l.creditNote.invoice, { id: pid, label: `${l.invoiceLine.product.sku} ${l.invoiceLine.product.name}` })); r.bags -= l.bags; r.revenue -= paise(l.taxable); const c = costOn(pid, to); if (c != null) r.cost -= Math.round(c * 100) * l.bags; }
    return { from: fmtDate(from), to: fmtDate(to), by: q.by, note: 'Cost is the per-bag cost you entered (the one effective on the invoice date); where none is entered it falls back to the weighted average cost of stock received. Where no cost is known the profit is blank. Overheads are not shared out.',
      rows: [...m.values()].map((r) => ({ name: r.label, bags: r.bags, sales: r.revenue / 100, cost: r.unknown ? null : r.cost / 100, profit: r.unknown ? null : (r.revenue - r.cost) / 100, margin: r.unknown || !r.revenue ? null : r2(((r.revenue - r.cost) / r.revenue) * 100) })).sort((a, b) => b.sales - a.sales) };
  }

  // ───────── Outstanding reminders (links only; nothing is sent from here) ─────────
  @Get('reports/reminders')
  @Require('reports', 'view')
  async reminders(@CurrentUser() me: Principal) {
    const org = await this.prisma.organization.findUnique({ where: { id: me.organizationId }, select: { name: true } });
    const scope = me.role === 'Sales Executive' ? { assignedExecutiveId: me.employeeId ?? 'none' } : me.role === 'Outlet Manager' ? { locationId: me.locationId ?? 'none' } : {};
    const custs = await this.prisma.customer.findMany({ where: { organizationId: me.organizationId, ...scope }, select: { id: true, businessName: true, mobile: true } });
    const out = await this.books.outstanding(this.prisma, toDate(today()), custs.map((c) => c.id));
    return custs.flatMap((c) => { const o = out.get(c.id); if (!o || o.overdue <= 0) return []; const amt = o.overdue.toLocaleString('en-IN', { minimumFractionDigits: 2 });
      const text = `Dear ${c.businessName}, a payment of Rs ${amt} is overdue with ${org?.name ?? 'us'}. Please arrange it at the earliest. Thank you.`;
      return [{ customer: c.businessName, mobile: c.mobile, overdue: o.overdue, balance: o.balance, text, whatsapp: `https://wa.me/91${c.mobile}?text=${encodeURIComponent(text)}`, sms: `sms:+91${c.mobile}?body=${encodeURIComponent(text)}` }]; }).sort((a, b) => b.overdue - a.overdue);
  }

  // ───────── Daily summary ─────────
  @Get('reports/daily-summary')
  @Require('reports', 'view')
  async daily(@Query(new ZodPipe(z.object({ date: z.iso.date().optional() }))) q: { date?: string }, @CurrentUser() me: Principal) {
    if (!me.isOwner && !['Accounts Manager', 'Sales Head'].includes(me.role)) throw new ForbiddenException('No access');
    return this.summary(me.organizationId, q.date ?? today());
  }

  async summary(orgId: string, date: string) {
    const day = toDate(date);
    const [sales, recv, pay, orders, low] = await Promise.all([
      this.prisma.invoice.aggregate({ where: { customer: { organizationId: orgId }, status: 'ISSUED', invoiceDate: day }, _sum: { total: true }, _count: true }),
      this.prisma.journalLine.aggregate({ where: { credit: { gt: 0 }, account: { systemKey: 'RECEIVABLE' }, entry: { type: 'RECEIPT', entryDate: day, financialYear: { organizationId: orgId } } }, _sum: { credit: true } }),
      this.prisma.journalLine.aggregate({ where: { credit: { gt: 0 }, account: { OR: [{ isCash: true }, { isBank: true }] }, entry: { type: { in: ['PAYMENT', 'EXPENSE'] }, entryDate: day, financialYear: { organizationId: orgId } } }, _sum: { credit: true } }),
      this.prisma.order.count({ where: { customer: { organizationId: orgId }, status: { in: ['SUBMITTED', 'UNDER_REVIEW'] } } }),
      this.prisma.$queryRaw<{ n: bigint }[]>`SELECT CAST(COUNT(*) AS SIGNED) AS n FROM reorder_levels r LEFT JOIN (SELECT location_id, product_id, SUM(bags) AS bags FROM stock_balances GROUP BY 1,2) b ON b.location_id = r.location_id AND b.product_id = r.product_id WHERE COALESCE(b.bags,0) <= r.level_bags AND r.level_bags > 0`,
    ]);
    const cash = await this.prisma.journalLine.aggregate({ where: { account: { OR: [{ isCash: true }, { isBank: true }] }, entry: { entryDate: { lte: day }, financialYear: { organizationId: orgId } } }, _sum: { debit: true, credit: true } });
    const custs = await this.prisma.customer.findMany({ where: { organizationId: orgId }, select: { id: true } });
    const out = await this.books.outstanding(this.prisma, day, custs.map((c) => c.id));
    let owed = 0, overdue = 0; for (const o of out.values()) { owed += o.balance; overdue += o.overdue; }
    return { date, invoices: sales._count, sales: Number(sales._sum.total ?? 0), collections: Number(recv._sum.credit ?? 0), payments: Number(pay._sum.credit ?? 0), cashAndBank: (paise(cash._sum.debit ?? 0) - paise(cash._sum.credit ?? 0)) / 100, customersOwe: r2(owed), overdue: r2(overdue), ordersAwaitingApproval: orders, belowReorderLevel: Number(low[0]?.n ?? 0) };
  }
}
