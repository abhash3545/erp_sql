import { nextCode } from '../common/codes';
import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { toDate, today, fmtDate as d } from '../common/dates';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { JournalService, paise } from './journal.service';

const money = z.coerce.number().refine((v) => v > 0 && v <= 1_000_000_000, 'must be more than zero').refine((v) => Math.round(v * 100) / 100 === v, 'at most 2 decimals');

const claimBody = z.strictObject({ date: z.iso.date(), accountId: z.uuid(), amount: money, description: z.string().trim().min(3).max(300) });
const decideBody = z.strictObject({ approve: z.boolean(), note: z.string().trim().max(300).optional() });
const payBody = z.strictObject({ date: z.iso.date(), cashBankId: z.uuid() });
const assetBody = z.strictObject({
  code: z.union([z.string().trim().min(1).max(20), z.literal('')]).optional(), name: z.string().trim().min(2).max(150), purchaseDate: z.iso.date(), cost: money,
  residualValue: z.coerce.number().min(0).max(1_000_000_000).default(0), method: z.enum(['SLM', 'WDV']), lifeYears: z.coerce.number().min(0.5).max(60).optional(), wdvRate: z.coerce.number().gt(0).lt(100).optional(),
  assetAccountId: z.uuid(), note: z.string().trim().max(300).optional(),
});
const tdsBody = z.strictObject({ supplierId: z.uuid(), section: z.string().trim().min(2).max(10), date: z.iso.date(), baseAmount: money, rate: z.coerce.number().gt(0).lte(30), note: z.string().trim().max(300).optional() });
const tdsDeposit = z.strictObject({ ids: z.array(z.uuid()).min(1).max(200), date: z.iso.date(), cashBankId: z.uuid(), challanNo: z.string().trim().min(3).max(30) });

/** Depreciation for one month, in paise. Pure so it can be tested. */
export function monthlyDepreciation(a: { cost: number; residual: number; method: string; lifeYears: number | null; wdvRate: number | null }, accumulatedPaise: number): number {
  const cost = Math.round(a.cost * 100), floor = Math.round(a.residual * 100);
  const room = Math.max(0, cost - floor - accumulatedPaise);
  if (room === 0) return 0;
  let m: number;
  if (a.method === 'SLM') m = Math.round((cost - floor) / ((a.lifeYears ?? 1) * 12));
  else m = Math.round(((cost - accumulatedPaise) * ((a.wdvRate ?? 0) / 100)) / 12);
  return Math.min(room, Math.max(0, m));
}

/** Expense claims, fixed assets with depreciation, and TDS deducted from suppliers. */
@Controller()
export class AssetsController {
  constructor(private readonly prisma: PrismaService, private readonly books: JournalService) {}

  // ───────── Expense claims ─────────
  private canSeeAll = (me: Principal) => me.isOwner || me.permissions.includes('accounts.approve');

  @Get('claims')
  async claims(@Query('scope') scope: string | undefined, @CurrentUser() me: Principal) {
    const all = scope === 'all' && this.canSeeAll(me);
    const rows = await this.prisma.expenseClaim.findMany({ where: { organizationId: me.organizationId, ...(all ? {} : { employeeId: me.employeeId }) }, orderBy: { number: 'desc' }, take: 300 });
    const emps = new Map((await this.prisma.employee.findMany({ where: { id: { in: rows.map((r) => r.employeeId) } }, select: { id: true, name: true } })).map((e) => [e.id, e.name]));
    const accs = new Map((await this.prisma.account.findMany({ where: { id: { in: rows.map((r) => r.accountId) } }, select: { id: true, name: true } })).map((a) => [a.id, a.name]));
    return rows.map((r) => ({ id: r.id, number: r.number, date: d(r.claimDate), employee: emps.get(r.employeeId) ?? '', expense: accs.get(r.accountId) ?? '', amount: Number(r.amount), description: r.description, status: r.status, note: r.decisionNote ?? '' }));
  }

  @Post('claims')
  async claim(@Body(new ZodPipe(claimBody)) b: z.infer<typeof claimBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (b.date > today()) throw new BadRequestException('date: cannot be in the future');
    if (!me.employeeId) throw new BadRequestException('Only employees can raise claims');
    const a = await this.prisma.account.findFirst({ where: { id: b.accountId, isActive: true, group: { type: 'EXPENSE' } } });
    if (!a) throw new BadRequestException('accountId: choose an expense account');
    const c = await this.prisma.expenseClaim.create({ data: { organizationId: me.organizationId, employeeId: me.employeeId, claimDate: toDate(b.date), accountId: a.id, amount: b.amount, description: b.description } });
    await audit(this.prisma, { userId: me.userId, action: 'CLAIM_CREATE', entity: 'expense_claim', entityId: c.id, newValue: b, ip: req.ip });
    return { id: c.id, number: c.number };
  }

  @Post('claims/:id/decide')
  @Require('accounts', 'approve')
  decide(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(decideBody)) b: z.infer<typeof decideBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.expenseClaim.findFirst({ where: { id, organizationId: me.organizationId } });
      if (!c) throw new NotFoundException('Claim not found');
      if (c.status !== 'PENDING') throw new BadRequestException(`This claim is already ${c.status.toLowerCase()}`);
      if (c.employeeId === me.employeeId) throw new ForbiddenException('You cannot decide your own claim');
      if (!b.approve && !b.note) throw new BadRequestException('note: please give a reason for rejecting');
      let entryId: string | null = null;
      if (b.approve) {
        const e = await this.books.post(tx, { type: 'EXPENSE', date: c.claimDate, narration: `Expense claim #${c.number}: ${c.description}`, userId: me.userId, refType: 'VOUCHER',
          lines: [{ accountId: c.accountId, debit: Number(c.amount) }, { accountId: await this.books.accountId(tx, 'CLAIMS_PAY'), credit: Number(c.amount) }] });
        entryId = e.id;
      }
      await tx.expenseClaim.update({ where: { id }, data: { status: b.approve ? 'APPROVED' : 'REJECTED', decidedBy: me.userId, decidedAt: new Date(), decisionNote: b.note ?? null, approvalEntryId: entryId } });
      await audit(tx, { userId: me.userId, action: b.approve ? 'CLAIM_APPROVE' : 'CLAIM_REJECT', entity: 'expense_claim', entityId: id, ip: req.ip });
      return { status: b.approve ? 'APPROVED' : 'REJECTED' };
    });
  }

  @Post('claims/:id/pay')
  @Require('accounts', 'create')
  pay(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(payBody)) b: z.infer<typeof payBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (b.date > today()) throw new BadRequestException('date: cannot be in the future');
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.expenseClaim.findFirst({ where: { id, organizationId: me.organizationId } });
      if (!c) throw new NotFoundException('Claim not found');
      if (c.status !== 'APPROVED') throw new BadRequestException('Only an approved claim can be paid');
      const cb = await tx.account.findFirst({ where: { id: b.cashBankId, OR: [{ isCash: true }, { isBank: true }] } });
      if (!cb) throw new BadRequestException('cashBankId: choose a cash, petty cash or bank account');
      const e = await this.books.post(tx, { type: 'PAYMENT', date: toDate(b.date), narration: `Paid expense claim #${c.number}`, userId: me.userId, refType: 'VOUCHER',
        lines: [{ accountId: await this.books.accountId(tx, 'CLAIMS_PAY'), debit: Number(c.amount) }, { accountId: cb.id, credit: Number(c.amount) }] });
      await tx.expenseClaim.update({ where: { id }, data: { status: 'PAID', paidEntryId: e.id } });
      await audit(tx, { userId: me.userId, action: 'CLAIM_PAY', entity: 'expense_claim', entityId: id, ip: req.ip });
      return { status: 'PAID', voucher: e.number };
    });
  }

  // ───────── Fixed assets ─────────
  @Get('assets')
  @Require('accounts', 'view')
  async assets(@CurrentUser() me: Principal) {
    const rows = await this.prisma.fixedAsset.findMany({ where: { organizationId: me.organizationId }, orderBy: { code: 'asc' } });
    const dep = await this.prisma.depreciationEntry.groupBy({ by: ['assetId'], where: { assetId: { in: rows.map((r) => r.id) } }, _sum: { amount: true } });
    return rows.map((a) => { const acc = Number(dep.find((x) => x.assetId === a.id)?._sum.amount ?? 0);
      return { id: a.id, code: a.code, name: a.name, purchased: d(a.purchaseDate), cost: Number(a.cost), residual: Number(a.residualValue), method: a.method === 'SLM' ? 'Straight line' : 'Reducing balance', accumulated: acc, bookValue: Math.round((Number(a.cost) - acc) * 100) / 100, status: a.status === 'ACTIVE' ? 'Active' : 'Disposed' }; });
  }

  @Post('assets')
  @Require('accounts', 'approve')
  async addAsset(@Body(new ZodPipe(assetBody)) b: z.infer<typeof assetBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (b.method === 'SLM' && !b.lifeYears) throw new BadRequestException('lifeYears: required for straight line');
    if (b.method === 'WDV' && !b.wdvRate) throw new BadRequestException('wdvRate: required for reducing balance');
    if (b.residualValue >= b.cost) throw new BadRequestException('residualValue: must be less than the cost');
    const acc = await this.prisma.account.findFirst({ where: { id: b.assetAccountId, isActive: true, group: { type: 'ASSET' } } });
    if (!acc) throw new BadRequestException('assetAccountId: choose a fixed asset account');
    try {
      const code = b.code || await this.prisma.$transaction((tx) => nextCode(tx, 'asset', me.organizationId));
      const a = await this.prisma.fixedAsset.create({ data: { organizationId: me.organizationId, code, name: b.name, purchaseDate: toDate(b.purchaseDate), cost: b.cost, residualValue: b.residualValue, method: b.method, lifeYears: b.lifeYears ?? null, wdvRate: b.wdvRate ?? null, assetAccountId: acc.id, note: b.note ?? null } });
      await audit(this.prisma, { userId: me.userId, action: 'ASSET_ADD', entity: 'fixed_asset', entityId: a.id, newValue: b, ip: req.ip });
      return { id: a.id };
    } catch (e) { if ((e as { code?: string }).code === 'P2002') throw new BadRequestException('code: this asset code already exists'); throw e; }
  }

  /** One journal for all assets for the month; running it again for the same month adds nothing. */
  @Post('assets/depreciate')
  @Require('accounts', 'approve')
  depreciate(@Body(new ZodPipe(z.strictObject({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }))) b: { month: string }, @CurrentUser() me: Principal, @Req() req: Request) {
    const [y, m] = b.month.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1)), last = new Date(Date.UTC(y, m, 0));
    if (d(last) > today()) throw new BadRequestException('month: depreciation can only be run once the month has ended');
    return this.prisma.$transaction(async (tx) => {
      const assets = await tx.fixedAsset.findMany({ where: { organizationId: me.organizationId, status: 'ACTIVE', purchaseDate: { lte: last } } });
      const done = await tx.depreciationEntry.findMany({ where: { assetId: { in: assets.map((a) => a.id) } }, select: { assetId: true, month: true, amount: true } });
      const todo: { a: (typeof assets)[number]; amt: number }[] = [];
      for (const a of assets) {
        if (done.some((x) => x.assetId === a.id && d(x.month) === d(first))) continue;
        if (a.disposedOn && a.disposedOn < first) continue;
        const acc = done.filter((x) => x.assetId === a.id).reduce((s, x) => s + paise(x.amount), 0);
        const amt = monthlyDepreciation({ cost: Number(a.cost), residual: Number(a.residualValue), method: a.method, lifeYears: a.lifeYears ? Number(a.lifeYears) : null, wdvRate: a.wdvRate ? Number(a.wdvRate) : null }, acc);
        if (amt > 0) todo.push({ a, amt });
      }
      if (!todo.length) return { posted: 0, total: 0, voucher: null };
      const total = todo.reduce((s, x) => s + x.amt, 0);
      const e = await this.books.post(tx, { type: 'JOURNAL', date: last, narration: `Depreciation for ${b.month}`, userId: me.userId, refType: 'VOUCHER',
        lines: [{ accountId: await this.books.accountId(tx, 'DEPR_EXP'), debit: total / 100 }, { accountId: await this.books.accountId(tx, 'ACC_DEP'), credit: total / 100 }] });
      await tx.depreciationEntry.createMany({ data: todo.map((x) => ({ assetId: x.a.id, month: first, amount: x.amt / 100, journalEntryId: e.id })) });
      await audit(tx, { userId: me.userId, action: 'DEPRECIATION_RUN', entity: 'journal_entry', entityId: e.id, newValue: { month: b.month, assets: todo.length, total: total / 100 }, ip: req.ip });
      return { posted: todo.length, total: total / 100, voucher: e.number };
    });
  }

  /** Marks the asset as disposed and stops depreciation. The sale or write-off itself is a normal voucher. */
  @Post('assets/:id/dispose')
  @Require('accounts', 'approve')
  async dispose(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(z.strictObject({ date: z.iso.date(), note: z.string().trim().max(300).optional() }))) b: { date: string; note?: string }, @CurrentUser() me: Principal) {
    const r = await this.prisma.fixedAsset.updateMany({ where: { id, organizationId: me.organizationId, status: 'ACTIVE' }, data: { status: 'DISPOSED', disposedOn: toDate(b.date), note: b.note ?? null } });
    if (!r.count) throw new NotFoundException('No active asset found');
    return { status: 'DISPOSED' };
  }

  // ───────── TDS ─────────
  @Get('tds')
  @Require('accounts', 'view')
  async tds(@Query('quarter') quarter: string | undefined, @CurrentUser() me: Principal) {
    const rows = await this.prisma.tdsEntry.findMany({ where: { organizationId: me.organizationId }, orderBy: { deductionDate: 'desc' }, take: 500 });
    const sup = new Map((await this.prisma.supplier.findMany({ where: { id: { in: rows.map((r) => r.supplierId) } }, select: { id: true, name: true, pan: true } })).map((s) => [s.id, s]));
    const q = (v: Date) => { const m = v.getUTCMonth() + 1, y = v.getUTCFullYear(); const fy = m >= 4 ? y : y - 1; return `${fy}-${String((fy + 1) % 100).padStart(2, '0')} Q${m >= 4 && m <= 6 ? 1 : m >= 7 && m <= 9 ? 2 : m >= 10 ? 3 : 4}`; };
    return rows.map((r) => ({ id: r.id, date: d(r.deductionDate), quarter: q(r.deductionDate), supplier: sup.get(r.supplierId)?.name ?? '', pan: sup.get(r.supplierId)?.pan ?? '', section: r.section, base: Number(r.baseAmount), rate: Number(r.rate), tds: Number(r.amount), status: r.depositEntryId ? 'Deposited' : 'To deposit', challan: r.challanNo ?? '' }))
      .filter((r) => !quarter || r.quarter === quarter);
  }

  /** TDS is deducted from what we owe the supplier: Dr suppliers, Cr TDS payable. */
  @Post('tds')
  @Require('accounts', 'create')
  record(@Body(new ZodPipe(tdsBody)) b: z.infer<typeof tdsBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (b.date > today()) throw new BadRequestException('date: cannot be in the future');
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.supplier.findFirst({ where: { id: b.supplierId, organizationId: me.organizationId } });
      if (!s) throw new BadRequestException('supplierId: unknown supplier');
      const amt = Math.round((Math.round(b.baseAmount * 100) * b.rate) / 100) / 100;
      const e = await this.books.post(tx, { type: 'JOURNAL', date: toDate(b.date), narration: `TDS u/s ${b.section} on ${s.name}`, userId: me.userId, refType: 'VOUCHER',
        lines: [{ accountId: await this.books.accountId(tx, 'PAYABLE'), supplierId: s.id, debit: amt, memo: `TDS ${b.section}` }, { accountId: await this.books.accountId(tx, 'TDS_PAY'), credit: amt }] });
      const t = await tx.tdsEntry.create({ data: { organizationId: me.organizationId, supplierId: s.id, section: b.section, deductionDate: toDate(b.date), baseAmount: b.baseAmount, rate: b.rate, amount: amt, journalEntryId: e.id, note: b.note ?? null, createdBy: me.userId } });
      await audit(tx, { userId: me.userId, action: 'TDS_RECORD', entity: 'tds_entry', entityId: t.id, newValue: { ...b, amount: amt }, ip: req.ip });
      return { id: t.id, tds: amt, voucher: e.number };
    });
  }

  @Post('tds/deposit')
  @Require('accounts', 'approve')
  deposit(@Body(new ZodPipe(tdsDeposit)) b: z.infer<typeof tdsDeposit>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (b.date > today()) throw new BadRequestException('date: cannot be in the future');
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.tdsEntry.findMany({ where: { id: { in: b.ids }, organizationId: me.organizationId, depositEntryId: null } });
      if (rows.length !== new Set(b.ids).size) throw new BadRequestException('Some entries are missing or already deposited');
      const cb = await tx.account.findFirst({ where: { id: b.cashBankId, isBank: true } });
      if (!cb) throw new BadRequestException('cashBankId: choose a bank account');
      const total = rows.reduce((s, r) => s + paise(r.amount), 0) / 100;
      const e = await this.books.post(tx, { type: 'PAYMENT', date: toDate(b.date), narration: `TDS deposited, challan ${b.challanNo}`, userId: me.userId, refType: 'VOUCHER',
        lines: [{ accountId: await this.books.accountId(tx, 'TDS_PAY'), debit: total }, { accountId: cb.id, credit: total }] });
      await tx.tdsEntry.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { depositEntryId: e.id, challanNo: b.challanNo, depositedOn: toDate(b.date) } });
      await audit(tx, { userId: me.userId, action: 'TDS_DEPOSIT', entity: 'journal_entry', entityId: e.id, newValue: { count: rows.length, total }, ip: req.ip });
      return { deposited: rows.length, total, voucher: e.number };
    });
  }
}
