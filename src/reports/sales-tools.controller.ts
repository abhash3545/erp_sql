import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { JournalService, paise } from '../accounting/journal.service';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { fmtDate, toDate, today } from '../common/dates';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { r2, NONE } from '../common/util';

const d = fmtDate;

const addDays = (s: string, n: number) => new Date(toDate(s).getTime() + n * 86_400_000);
const month = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/, 'use YYYY-MM').optional() });
const costBody = z.strictObject({
  productId: z.uuid(), costPerBag: z.coerce.number().gt(0).max(1_000_000).refine((v) => Math.round(v * 100) / 100 === v, 'at most 2 decimals'),
  effectiveFrom: z.iso.date(), note: z.string().trim().max(300).optional(),
});
const ruleBody = z.strictObject({ perBag: z.coerce.number().min(0).max(100_000), collectionPct: z.coerce.number().min(0).max(100), minAchievementPct: z.coerce.number().min(0).max(1000) });

/** Cost per bag latest effective on or before a date, from the manual cost table. */
export async function manualCosts(prisma: PrismaService, orgId: string, productIds: string[]) {
  const rows = await prisma.productCost.findMany({ where: { organizationId: orgId, productId: { in: productIds } }, orderBy: { effectiveFrom: 'asc' } });
  return (productId: string, date: Date): number | null => {
    let found: number | null = null;
    for (const r of rows) if (r.productId === productId && r.effectiveFrom <= date) found = Number(r.costPerBag);
    return found;
  };
}

/** Open items (FIFO-settled) with their due dates, for forecasting. */
async function openItems(prisma: PrismaService, side: 'RECEIVABLE' | 'PAYABLE', asOf: Date) {
  const rec = side === 'RECEIVABLE';
  const lines = await prisma.journalLine.findMany({
    where: { ...(rec ? { customerId: { not: null } } : { supplierId: { not: null } }), account: { systemKey: side }, entry: { entryDate: { lte: asOf } } },
    select: { customerId: true, supplierId: true, debit: true, credit: true, dueDate: true, entry: { select: { entryDate: true } } },
    orderBy: [{ entry: { entryDate: 'asc' } }, { id: 'asc' }],
  });
  const by = new Map<string, typeof lines>();
  for (const l of lines) { const k = (rec ? l.customerId : l.supplierId)!; by.set(k, [...(by.get(k) ?? []), l]); }
  const open: { due: Date; amt: number }[] = [];
  for (const ls of by.values()) {
    let settle = ls.reduce((s, l) => s + paise(rec ? l.credit : l.debit), 0);
    for (const l of ls) {
      let amt = paise(rec ? l.debit : l.credit); if (!amt) continue;
      const use = Math.min(settle, amt); settle -= use; amt -= use;
      if (amt > 0) open.push({ due: l.dueDate ?? l.entry.entryDate, amt });
    }
  }
  return open;
}

/** Manual cost per bag, executive board and incentives, customer risk, cash-flow forecast and the customer snapshot. */
@Controller()
export class SalesToolsController {
  constructor(private readonly prisma: PrismaService, private readonly books: JournalService) {}

  // ───────── Manual cost per bag ─────────
  @Get('costs')
  @Require('pricing', 'view')
  async costs(@CurrentUser() me: Principal) {
    const rows = await this.prisma.productCost.findMany({ where: { organizationId: me.organizationId }, orderBy: [{ effectiveFrom: 'desc' }], take: 500, });
    const ps = new Map((await this.prisma.product.findMany({ where: { id: { in: rows.map((r) => r.productId) } }, select: { id: true, sku: true, name: true } })).map((p) => [p.id, `${p.sku} ${p.name}`]));
    return rows.map((r) => ({ id: r.id, product: ps.get(r.productId) ?? '', costPerBag: Number(r.costPerBag), effectiveFrom: d(r.effectiveFrom), note: r.note ?? '' }));
  }

  @Post('costs')
  @Require('pricing', 'create')
  async setCost(@Body(new ZodPipe(costBody)) b: z.infer<typeof costBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (b.effectiveFrom > today()) throw new BadRequestException('effectiveFrom: cannot be in the future');
    if (!(await this.prisma.product.findFirst({ where: { id: b.productId } }))) throw new BadRequestException('productId: unknown product');
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.productCost.upsert({ where: { productId_effectiveFrom: { productId: b.productId, effectiveFrom: toDate(b.effectiveFrom) } }, create: { organizationId: me.organizationId, productId: b.productId, costPerBag: b.costPerBag, effectiveFrom: toDate(b.effectiveFrom), note: b.note, createdBy: me.userId }, update: { costPerBag: b.costPerBag, note: b.note } });
      await audit(tx, { userId: me.userId, action: 'PRODUCT_COST_SET', entity: 'product_cost', entityId: c.id, newValue: b, ip: req.ip });
      return { id: c.id };
    });
  }

  // ───────── Incentive rule ─────────
  @Get('team/incentive-rule')
  @Require('team', 'view')
  async rule(@CurrentUser() me: Principal) {
    const r = await this.prisma.incentiveRule.findUnique({ where: { organizationId: me.organizationId } });
    return { perBag: Number(r?.perBag ?? 0), collectionPct: Number(r?.collectionPct ?? 0), minAchievementPct: Number(r?.minAchievementPct ?? 0) };
  }

  @Put('team/incentive-rule')
  @Require('team', 'edit')
  async setRule(@Body(new ZodPipe(ruleBody)) b: z.infer<typeof ruleBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (me.role === 'Sales Executive') throw new ForbiddenException('No access');
    await this.prisma.$transaction(async (tx) => {
      await tx.incentiveRule.upsert({ where: { organizationId: me.organizationId }, create: { organizationId: me.organizationId, ...b, updatedBy: me.userId }, update: { ...b, updatedBy: me.userId, updatedAt: new Date() } });
      await audit(tx, { userId: me.userId, action: 'INCENTIVE_RULE_SET', entity: 'incentive_rule', entityId: me.organizationId, newValue: b, ip: req.ip });
    });
    return { ok: true };
  }

  // ───────── Executive board: bags and collections against target, incentive, overdue ─────────
  @Get('team/board')
  @Require('team', 'view')
  async board(@Query(new ZodPipe(month)) q: { month?: string }, @CurrentUser() me: Principal) {
    const ym = q.month ?? today().slice(0, 7);
    const from = toDate(`${ym}-01`); const next = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
    const emps = await this.prisma.employee.findMany({ where: { organizationId: me.organizationId, user: { role: { name: 'Sales Executive' } }, ...(me.role === 'Sales Executive' ? { id: me.employeeId ?? NONE } : {}) }, select: { id: true, name: true, code: true } });
    const ids = emps.map((e) => e.id);
    const [targets, rule, custs] = await Promise.all([
      this.prisma.salesTarget.findMany({ where: { month: from, employeeId: { in: ids } } }),
      this.prisma.incentiveRule.findUnique({ where: { organizationId: me.organizationId } }),
      this.prisma.customer.findMany({ where: { organizationId: me.organizationId, assignedExecutiveId: { in: ids } }, select: { id: true, assignedExecutiveId: true } }),
    ]);
    const exec = new Map(custs.map((c) => [c.id, c.assignedExecutiveId!]));
    const cids = custs.map((c) => c.id);
    const inv = await this.prisma.invoiceLine.findMany({ where: { invoice: { status: 'ISSUED', invoiceDate: { gte: from, lt: next }, customerId: { in: cids } } }, select: { bags: true, invoice: { select: { customerId: true } } } });
    const cn = await this.prisma.creditNoteLine.findMany({ where: { creditNote: { noteDate: { gte: from, lt: next }, invoice: { customerId: { in: cids } } } }, select: { bags: true, creditNote: { select: { invoice: { select: { customerId: true } } } } } });
    const rc = await this.prisma.journalLine.findMany({ where: { customerId: { in: cids }, credit: { gt: 0 }, account: { systemKey: 'RECEIVABLE' }, entry: { type: 'RECEIPT', entryDate: { gte: from, lt: next } } }, select: { customerId: true, credit: true } });
    const bags = new Map<string, number>(), coll = new Map<string, number>();
    for (const l of inv) bags.set(exec.get(l.invoice.customerId)!, (bags.get(exec.get(l.invoice.customerId)!) ?? 0) + l.bags);
    for (const l of cn) bags.set(exec.get(l.creditNote.invoice.customerId)!, (bags.get(exec.get(l.creditNote.invoice.customerId)!) ?? 0) - l.bags);
    for (const l of rc) coll.set(exec.get(l.customerId!)!, (coll.get(exec.get(l.customerId!)!) ?? 0) + paise(l.credit));
    const out = await this.books.outstanding(this.prisma, toDate(today()), cids);
    const over = new Map<string, { amount: number; customers: number }>();
    for (const c of custs) { const o = out.get(c.id)?.overdue ?? 0; if (o > 0) { const r = over.get(c.assignedExecutiveId!) ?? { amount: 0, customers: 0 }; r.amount += o; r.customers++; over.set(c.assignedExecutiveId!, r); } }
    const pr = { perBag: Number(rule?.perBag ?? 0), pct: Number(rule?.collectionPct ?? 0), min: Number(rule?.minAchievementPct ?? 0) };
    const rows = emps.map((e) => {
      const t = targets.find((x) => x.employeeId === e.id); const b = bags.get(e.id) ?? 0; const c = (coll.get(e.id) ?? 0) / 100;
      const tb = t?.bags ?? 0, tc = Number(t?.collections ?? 0);
      const bagPct = tb ? r2((b / tb) * 100) : null; const colPct = tc ? r2((c / tc) * 100) : null;
      const eligible = pr.min === 0 || (bagPct !== null && bagPct >= pr.min);
      const incentive = eligible ? r2(Math.max(b, 0) * pr.perBag + (c * pr.pct) / 100) : 0;
      return { id: e.id, executive: `${e.code} ${e.name}`, targetBags: tb, bags: b, bagsPercent: bagPct, targetCollections: tc, collections: r2(c), collectionsPercent: colPct, incentive, eligible, overdueCustomers: over.get(e.id)?.customers ?? 0, overdueAmount: r2(over.get(e.id)?.amount ?? 0) };
    });
    return { month: ym, rule: { perBag: pr.perBag, collectionPct: pr.pct, minAchievementPct: pr.min }, note: 'Collections are customer receipts dated in the month, for customers assigned to the executive. Incentive is a calculation only; pay it through payroll.', rows };
  }

  // ───────── Customer risk score ─────────
  @Get('customers/risk')
  @Require('customers', 'view')
  async risk(@CurrentUser() me: Principal) {
    const scope = me.role === 'Sales Executive' ? { assignedExecutiveId: me.employeeId ?? NONE } : me.role === 'Outlet Manager' ? { locationId: me.locationId ?? NONE } : {};
    const custs = await this.prisma.customer.findMany({ where: { organizationId: me.organizationId, ...scope }, select: { id: true, businessName: true, creditLimit: true, assignedExecutive: { select: { name: true } } } });
    const ids = custs.map((c) => c.id); const now = today();
    const out = await this.books.outstanding(this.prisma, toDate(now), ids);
    const a60 = addDays(now, -60), a120 = addDays(now, -120), a180 = addDays(now, -180);
    const lines = await this.prisma.invoiceLine.findMany({ where: { invoice: { status: 'ISSUED', customerId: { in: ids }, invoiceDate: { gte: a120 } } }, select: { bags: true, invoice: { select: { customerId: true, invoiceDate: true } } } });
    const last = await this.prisma.invoice.groupBy({ by: ['customerId'], where: { status: 'ISSUED', customerId: { in: ids } }, _max: { invoiceDate: true } });
    const bounced = await this.prisma.cheque.groupBy({ by: ['customerId'], where: { status: 'BOUNCED', customerId: { in: ids }, decidedOn: { gte: a180 } }, _count: true });
    const recent = new Map<string, number>(), prev = new Map<string, number>();
    for (const l of lines) { const m = l.invoice.invoiceDate >= a60 ? recent : prev; m.set(l.invoice.customerId, (m.get(l.invoice.customerId) ?? 0) + l.bags); }
    const lastBy = new Map(last.map((x) => [x.customerId, x._max.invoiceDate]));
    const bn = new Map(bounced.map((x) => [x.customerId!, x._count]));
    return custs.flatMap((c) => {
      const lastInv = lastBy.get(c.id); if (!lastInv) return [];
      const o = out.get(c.id); const bal = Math.max(o?.balance ?? 0, 0); const why: string[] = []; let s = 0;
      const lim = Number(c.creditLimit);
      if (lim > 0) { const u = bal / lim; if (u > 1) { s += 30; why.push(`over credit limit (${Math.round(u * 100)}%)`); } else if (u > 0.8) { s += 20; why.push(`${Math.round(u * 100)}% of credit limit used`); } else if (u > 0.6) { s += 10; why.push(`${Math.round(u * 100)}% of credit limit used`); } }
      else if (bal > 0) { s += 15; why.push('owes money with no credit limit set'); }
      if (bal > 0 && (o?.overdue ?? 0) > 0) { const sh = o!.overdue / bal; s += sh > 0.5 ? 25 : sh > 0.2 ? 15 : 5; why.push(`${Math.round(sh * 100)}% of the balance is overdue`); if ((o!.d61_90 + o!.d90p) > 0) { s += 10; why.push('some dues are over 60 days late'); } }
      const rb = recent.get(c.id) ?? 0, pb = prev.get(c.id) ?? 0;
      if (pb > 0 && rb < pb * 0.5) { s += 20; why.push(`bags fell from ${pb} to ${rb}`); } else if (pb > 0 && rb < pb * 0.8) { s += 10; why.push(`bags fell from ${pb} to ${rb}`); }
      const idle = Math.floor((toDate(now).getTime() - lastInv.getTime()) / 86_400_000);
      if (idle > 60) { s += 10; why.push(`no order for ${idle} days`); } else if (idle > 30) { s += 5; why.push(`no order for ${idle} days`); }
      const bc = bn.get(c.id) ?? 0; if (bc) { s += Math.min(15, bc * 15); why.push(`${bc} bounced cheque${bc > 1 ? 's' : ''} in 6 months`); }
      s = Math.min(100, s);
      return [{ id: c.id, customer: c.businessName, executive: c.assignedExecutive?.name ?? '', balance: r2(bal), overdue: o?.overdue ?? 0, creditLimit: lim, score: s, risk: s >= 50 ? 'High' : s >= 25 ? 'Medium' : 'Low', reasons: why.join('; ') || 'No warning signs' }];
    }).sort((a, b) => b.score - a.score);
  }

  // ───────── Cash-flow forecast ─────────
  @Get('reports/cash-flow')
  @Require('accounts', 'view')
  async cashFlow(@Query(new ZodPipe(z.object({ days: z.coerce.number().int().min(7).max(90).default(30), overduePct: z.coerce.number().min(0).max(100).default(50) }))) q: { days: number; overduePct: number }, @CurrentUser() me: Principal) {
    const now = today(); const asOf = toDate(now); const end = addDays(now, q.days);
    const accs = await this.prisma.account.findMany({ where: { OR: [{ isCash: true }, { isBank: true }] }, select: { id: true } });
    const agg = await this.prisma.journalLine.aggregate({ where: { accountId: { in: accs.map((a) => a.id) }, entry: { entryDate: { lte: asOf }, financialYear: { organizationId: me.organizationId } } }, _sum: { debit: true, credit: true } });
    const opening = (paise(agg._sum.debit ?? 0) - paise(agg._sum.credit ?? 0)) / 100;
    const weeks = Math.ceil(q.days / 7);
    const buckets = Array.from({ length: weeks }, (_, i) => ({ from: d(addDays(now, i * 7)), to: d(addDays(now, Math.min(q.days, (i + 1) * 7) - 1)), receivables: 0, cheques: 0, payables: 0, chequesOut: 0 }));
    const slot = (due: Date) => Math.min(weeks - 1, Math.max(0, Math.floor((due.getTime() - asOf.getTime()) / 86_400_000 / 7)));
    let overdueIn = 0, overdueOut = 0, beyond = 0;
    for (const o of await openItems(this.prisma, 'RECEIVABLE', asOf)) {
      if (o.due < asOf) { overdueIn += o.amt; buckets[0]!.receivables += (o.amt * q.overduePct) / 100; } else if (o.due < end) buckets[slot(o.due)]!.receivables += o.amt; else beyond += o.amt;
    }
    for (const o of await openItems(this.prisma, 'PAYABLE', asOf)) {
      if (o.due < asOf) { overdueOut += o.amt; buckets[0]!.payables += o.amt; } else if (o.due < end) buckets[slot(o.due)]!.payables += o.amt;
    }
    const chq = await this.prisma.cheque.findMany({ where: { organizationId: me.organizationId, status: { in: ['PENDING', 'DEPOSITED'] }, journalEntryId: null, chequeDate: { lt: end } } });
    for (const c of chq) { const b = buckets[slot(c.chequeDate < asOf ? asOf : c.chequeDate)]!; if (c.direction === 'RECEIVED') b.cheques += paise(c.amount); else b.chequesOut += paise(c.amount); }
    let run = Math.round(opening * 100); let low = run;
    const rows = buckets.map((b) => {
      const inflow = b.receivables + b.cheques, outflow = b.payables + b.chequesOut; run += inflow - outflow; low = Math.min(low, run);
      return { week: `${b.from} to ${b.to}`, collections: r2(b.receivables / 100), chequesIn: r2(b.cheques / 100), payments: r2(b.payables / 100), chequesOut: r2(b.chequesOut / 100), closing: r2(run / 100) };
    });
    return { asOf: now, days: q.days, opening: r2(opening), lowestBalance: r2(low / 100), shortfall: low < 0, overdueReceivables: r2(overdueIn / 100), overdueCountedPercent: q.overduePct, overduePayables: r2(overdueOut / 100), receivablesDueLater: r2(beyond / 100), rows,
      note: `Opening is cash plus bank today. Customer dues come in on their due dates, and ${q.overduePct}% of dues already overdue are assumed collected in the first week. Supplier bills are paid on their due dates; overdue bills are paid in week 1. Cheques not yet booked are counted on their cheque date. Payroll, rent, taxes and expenses not yet entered are NOT included.` };
  }

  /** Things that need attention now, limited to what the signed-in person may see. */
  @Get('alerts')
  async alerts(@CurrentUser() me: Principal) {
    const can = (p: string) => me.isOwner || me.permissions.includes(p);
    const out: { kind: string; severity: 'high' | 'medium'; text: string; href?: string }[] = [];
    const now = today(); const asOf = toDate(now);
    if (can('customers.view')) {
      const scope = me.role === 'Sales Executive' ? { assignedExecutiveId: me.employeeId ?? NONE } : me.role === 'Outlet Manager' ? { locationId: me.locationId ?? NONE } : {};
      const cs = await this.prisma.customer.findMany({ where: { organizationId: me.organizationId, creditLimit: { gt: 0 }, ...scope }, select: { id: true, businessName: true, creditLimit: true } });
      const o = await this.books.outstanding(this.prisma, asOf, cs.map((c) => c.id));
      for (const c of cs) { const b = o.get(c.id)?.balance ?? 0; if (b > Number(c.creditLimit)) out.push({ kind: 'Credit limit', severity: 'high', text: `${c.businessName} owes ₹${b.toLocaleString('en-IN')}, over the limit of ₹${Number(c.creditLimit).toLocaleString('en-IN')}`, href: '/customers/?tab=snapshot' }); }
    }
    if (can('accounts.view')) {
      const since = addDays(now, -30);
      const bounced = await this.prisma.cheque.count({ where: { organizationId: me.organizationId, status: 'BOUNCED', decidedOn: { gte: since } } });
      if (bounced) out.push({ kind: 'Cheques', severity: 'high', text: `${bounced} cheque${bounced > 1 ? 's' : ''} bounced in the last 30 days`, href: '/accounts/?tab=cheques' });
      const due = await this.prisma.cheque.count({ where: { organizationId: me.organizationId, status: { in: ['PENDING', 'DEPOSITED'] }, chequeDate: { lte: addDays(now, 3) } } });
      if (due) out.push({ kind: 'Cheques', severity: 'medium', text: `${due} cheque${due > 1 ? 's' : ''} due within 3 days or already due`, href: '/accounts/?tab=cheques' });
    }
    if (can('purchases.view')) {
      const ms = await this.prisma.rawMaterial.findMany({ where: { organizationId: me.organizationId, isActive: true, reorderKg: { gt: 0 } } });
      const st = await this.prisma.rawMaterialMovement.groupBy({ by: ['materialId'], where: { organizationId: me.organizationId }, _sum: { qtyKg: true } });
      const have = new Map(st.map((x) => [x.materialId, Number(x._sum.qtyKg ?? 0)]));
      for (const m of ms) { const h = have.get(m.id) ?? 0; if (h <= Number(m.reorderKg)) out.push({ kind: 'Raw material', severity: 'medium', text: `${m.name} is down to ${h} kg (reorder at ${Number(m.reorderKg)} kg)`, href: '/purchases/?tab=materials' }); }
    }
    return out.slice(0, 30);
  }

  /** Lines of the customer's latest order, so a repeat order is one tap. */
  @Get('customers/:id/last-order')
  @Require('orders', 'create')
  async lastOrder(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    const c = await this.prisma.customer.findFirst({ where: { id, organizationId: me.organizationId } });
    if (!c) throw new BadRequestException('Unknown customer');
    if (me.role === 'Sales Executive' && c.assignedExecutiveId !== me.employeeId) throw new ForbiddenException('This customer is not assigned to you');
    if (me.role === 'Outlet Manager' && c.locationId !== me.locationId) throw new ForbiddenException('This customer belongs to another outlet');
    const o = await this.prisma.order.findFirst({ where: { customerId: id, status: { notIn: ['DRAFT', 'REJECTED'] } }, orderBy: [{ orderDate: 'desc' }, { number: 'desc' }], include: { lines: { select: { productId: true, bags: true } } } });
    return { date: o ? d(o.orderDate) : null, lines: o?.lines ?? [] };
  }

  // ───────── One-tap customer snapshot ─────────
  @Get('customers/:id/snapshot')
  @Require('customers', 'view')
  async snapshot(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    const c = await this.prisma.customer.findFirst({ where: { id, organizationId: me.organizationId }, include: { assignedExecutive: { select: { name: true } } } });
    if (!c) throw new BadRequestException('Unknown customer');
    if (me.role === 'Sales Executive' && c.assignedExecutiveId !== me.employeeId) throw new ForbiddenException('This customer is not assigned to you');
    if (me.role === 'Outlet Manager' && c.locationId !== me.locationId) throw new ForbiddenException('This customer belongs to another outlet');
    const now = today();
    const [out, order, inv, rcpt, visit, tasks] = await Promise.all([
      this.books.outstanding(this.prisma, toDate(now), [id]),
      this.prisma.order.findFirst({ where: { customerId: id, status: { notIn: ['DRAFT', 'REJECTED'] } }, orderBy: [{ orderDate: 'desc' }, { number: 'desc' }], include: { lines: { select: { bags: true } } } }),
      this.prisma.invoice.findFirst({ where: { customerId: id, status: 'ISSUED' }, orderBy: [{ invoiceDate: 'desc' }, { number: 'desc' }], select: { number: true, invoiceDate: true, total: true, lines: { select: { bags: true } } } }),
      this.prisma.journalLine.findFirst({ where: { customerId: id, credit: { gt: 0 }, account: { systemKey: 'RECEIVABLE' }, entry: { type: 'RECEIPT' } }, orderBy: { entry: { entryDate: 'desc' } }, select: { credit: true, entry: { select: { entryDate: true } } } }),
      this.prisma.visit.findFirst({ where: { customerId: id }, orderBy: { visitDate: 'desc' }, select: { visitDate: true, purpose: true, outcome: true } }),
      this.prisma.task.count({ where: { customerId: id, status: 'OPEN' } }),
    ]);
    const o = out.get(id);
    return { customer: c.businessName, mobile: c.mobile, executive: c.assignedExecutive?.name ?? '', creditLimit: Number(c.creditLimit), creditDays: c.creditDays,
      balance: o?.balance ?? 0, overdue: o?.overdue ?? 0, advance: o?.advance ?? 0, available: r2(Math.max(0, Number(c.creditLimit) - Math.max(o?.balance ?? 0, 0))),
      lastOrder: order ? { number: order.number, date: d(order.orderDate), bags: order.lines.reduce((s, l) => s + l.bags, 0), status: order.status } : null,
      lastInvoice: inv ? { number: inv.number, date: d(inv.invoiceDate), bags: inv.lines.reduce((s, l) => s + l.bags, 0), total: Number(inv.total) } : null,
      lastReceipt: rcpt ? { date: d(rcpt.entry.entryDate), amount: Number(rcpt.credit) } : null,
      lastVisit: visit ? { date: d(visit.visitDate), purpose: visit.purpose, outcome: visit.outcome ?? '' } : null, openTasks: tasks };
  }
}
