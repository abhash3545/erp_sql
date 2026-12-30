import { BadRequestException, Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { JournalService, type Line } from '../accounting/journal.service';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { assertNotFuture, fmtDate, isoDate, today, toDate } from '../common/dates';
import { json } from '../common/json';
import { ZodPipe } from '../common/zod.pipe';
import { toPaise, toRupees } from '../invoices/gst';
import { PrismaService } from '../prisma/prisma.service';
import { AttendanceService } from '../hr/attendance.service';
import { type Cfg, computeLine, type Structure } from './payroll.calc';

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must look like 2026-12');
const money = z.coerce.number().min(0).max(100_000_000).multipleOf(0.01);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const label = (m: string) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
const daysIn = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).getUTCDate();
const monthEnd = (m: string) => `${m}-${String(daysIn(m)).padStart(2, '0')}`;
const optText = (max: number) => z.string().trim().max(max).nullable().optional();

const settingsBody = z.strictObject({
  pfEmployeeRate: z.coerce.number().min(0).max(30), pfEmployerRate: z.coerce.number().min(0).max(30), pfWageCeiling: money,
  esiEmployeeRate: z.coerce.number().min(0).max(10), esiEmployerRate: z.coerce.number().min(0).max(10), esiGrossLimit: money, weeklyOff: z.coerce.number().int().min(0).max(6).optional(),
});
const salaryBody = z.strictObject({
  effectiveFrom: isoDate, basic: money, hra: money, otherAllowance: money, pfApplicable: z.boolean(), esiApplicable: z.boolean(),
  professionalTax: money, tdsMonthly: money, uan: optText(20), esiNumber: optText(20),
  pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'is not a valid PAN format').nullable().optional(),
  bankAccount: optText(30), ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'is not a valid IFSC').nullable().optional(),
});
const lineBody = z.strictObject({ daysPaid: z.coerce.number().min(0).max(31).multipleOf(0.5).optional(), extraEarnings: money.optional(), advanceRecovery: money.optional() });
const payBody = z.strictObject({ date: isoDate, mode: z.enum(['Cash', 'Bank transfer', 'UPI', 'Cheque']), cashBankId: z.uuid() });
const advanceBody = z.strictObject({
  employeeId: z.uuid(), date: isoDate, amount: money.refine((v) => v > 0, 'must be more than zero'), monthlyRecovery: money.refine((v) => v > 0, 'must be more than zero'),
  mode: z.enum(['Cash', 'Bank transfer', 'UPI', 'Cheque']), cashBankId: z.uuid(), note: z.string().trim().max(300).optional(),
});
const reasonBody = z.strictObject({ reason: z.string().trim().min(5).max(500) });
const runBody = z.strictObject({ month, allowUnmarked: z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]).optional() });

const numCfg = (s: Prisma.PayrollSettingsGetPayload<object>): Cfg => ({
  pfEmployeeRate: Number(s.pfEmployeeRate), pfEmployerRate: Number(s.pfEmployerRate), pfWageCeiling: toPaise(Number(s.pfWageCeiling)),
  esiEmployeeRate: Number(s.esiEmployeeRate), esiEmployerRate: Number(s.esiEmployerRate), esiGrossLimit: toPaise(Number(s.esiGrossLimit)),
});
const structOf = (s: Prisma.SalaryStructureGetPayload<object>): Structure => ({
  basic: toPaise(Number(s.basic)), hra: toPaise(Number(s.hra)), otherAllowance: toPaise(Number(s.otherAllowance)), pfApplicable: s.pfApplicable, esiApplicable: s.esiApplicable,
  professionalTax: toPaise(Number(s.professionalTax)), tdsMonthly: toPaise(Number(s.tdsMonthly)),
});
const num = (d: Prisma.Decimal | number) => Number(d);

@Controller('payroll')
export class PayrollController {
  constructor(private readonly prisma: PrismaService, private readonly books: JournalService, private readonly attendance: AttendanceService) {}

  private async settings(tx: Prisma.TransactionClient | PrismaService, orgId: string) {
    return (await tx.payrollSettings.findUnique({ where: { organizationId: orgId } })) ?? (await tx.payrollSettings.create({ data: { organizationId: orgId } }));
  }

  @Get('settings')
  @Require('payroll', 'view')
  async getSettings(@CurrentUser() me: Principal) {
    const s = await this.settings(this.prisma, me.organizationId);
    const { organizationId: _o, updatedAt: _u, ...rest } = s;
    return Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, Number(v)]));
  }

  @Put('settings')
  @Require('payroll', 'approve')
  async putSettings(@Body(new ZodPipe(settingsBody)) b: z.infer<typeof settingsBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    const after = await this.prisma.payrollSettings.upsert({ where: { organizationId: me.organizationId }, create: { organizationId: me.organizationId, ...b }, update: b });
    await audit(this.prisma, { userId: me.userId, action: 'PAYROLL_SETTINGS', entity: 'payroll_settings', entityId: me.organizationId, newValue: json(b), ip: req.ip });
    return { ok: true, updatedAt: after.updatedAt };
  }

  // ───────── Salary structures ─────────

  private async currentStructures(orgId: string, asOf: string) {
    const rows = await this.prisma.salaryStructure.findMany({ where: { employee: { organizationId: orgId }, effectiveFrom: { lte: toDate(asOf) } }, orderBy: { effectiveFrom: 'desc' } });
    const m = new Map<string, (typeof rows)[number]>();
    for (const r of rows) if (!m.has(r.employeeId)) m.set(r.employeeId, r);
    return m;
  }

  @Get('salaries')
  @Require('payroll', 'view')
  async salaries(@CurrentUser() me: Principal) {
    const emps = await this.prisma.employee.findMany({ where: { organizationId: me.organizationId, status: { not: 'LEFT' } }, orderBy: { code: 'asc' } });
    const cur = await this.currentStructures(me.organizationId, today());
    return emps.map((e) => {
      const s = cur.get(e.id);
      return {
        id: e.id, code: e.code, name: e.name, designation: e.designation ?? '', status: s ? 'Set' : 'No salary yet', effectiveFrom: s ? fmtDate(s.effectiveFrom) : '',
        basic: s ? num(s.basic) : 0, hra: s ? num(s.hra) : 0, otherAllowance: s ? num(s.otherAllowance) : 0, gross: s ? num(s.basic) + num(s.hra) + num(s.otherAllowance) : 0,
        pfApplicable: s?.pfApplicable ?? false, esiApplicable: s?.esiApplicable ?? false, professionalTax: s ? num(s.professionalTax) : 0, tdsMonthly: s ? num(s.tdsMonthly) : 0,
        uan: s?.uan ?? e.uan ?? '', esiNumber: s?.esiNumber ?? e.esiNumber ?? '', pan: s?.pan ?? e.panNumber ?? '', bankAccount: s?.bankAccount ?? e.bankAccount ?? '', ifsc: s?.ifsc ?? e.bankIfsc ?? '',
      };
    });
  }

  /** Pay changes are added, never overwritten: the old figures stay for earlier months. */
  @Put('salaries/:employeeId')
  @Require('payroll', 'edit')
  async setSalary(@Param('employeeId', ParseUUIDPipe) employeeId: string, @Body(new ZodPipe(salaryBody)) b: z.infer<typeof salaryBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    const emp = await this.prisma.employee.findFirst({ where: { id: employeeId, organizationId: me.organizationId } });
    if (!emp) throw new NotFoundException('Employee not found');
    if (b.basic <= 0) throw new BadRequestException('basic: must be more than zero');
    if (await this.prisma.salaryStructure.findUnique({ where: { employeeId_effectiveFrom: { employeeId, effectiveFrom: toDate(b.effectiveFrom) } } })) throw new ConflictException('There is already a salary from this date. Choose a later date.');
    const locked = await this.prisma.payrollRun.findFirst({ where: { organizationId: me.organizationId, status: 'POSTED', month: { gte: b.effectiveFrom.slice(0, 7) } } });
    if (locked) throw new BadRequestException(`Payroll for ${label(locked.month)} is already posted. A new salary can only start after the last posted month.`);
    const { effectiveFrom, ...rest } = b;
    const s = await this.prisma.salaryStructure.create({ data: { ...rest, employeeId, effectiveFrom: toDate(effectiveFrom), createdById: me.userId } });
    await audit(this.prisma, { userId: me.userId, action: 'SALARY_SET', entity: 'employee', entityId: employeeId, newValue: json({ effectiveFrom, basic: b.basic, hra: b.hra, otherAllowance: b.otherAllowance }), ip: req.ip });
    return { id: s.id };
  }

  // ───────── Advances ─────────

  private async advanceBalances(tx: PrismaService | Prisma.TransactionClient, orgId: string) {
    const given = await tx.employeeAdvance.groupBy({ by: ['employeeId'], where: { employee: { organizationId: orgId } }, _sum: { amount: true, monthlyRecovery: true } });
    const back = await tx.payrollLine.groupBy({ by: ['employeeId'], where: { run: { organizationId: orgId, status: 'POSTED' } }, _sum: { advanceRecovery: true } });
    const rec = new Map(back.map((x) => [x.employeeId, toPaise(num(x._sum.advanceRecovery ?? 0))]));
    return new Map(given.map((g) => [g.employeeId, { given: toPaise(num(g._sum.amount ?? 0)), installment: toPaise(num(g._sum.monthlyRecovery ?? 0)), recovered: rec.get(g.employeeId) ?? 0 }]));
  }

  @Get('advances')
  @Require('payroll', 'view')
  async advances(@CurrentUser() me: Principal) {
    const bal = await this.advanceBalances(this.prisma, me.organizationId);
    const emps = await this.prisma.employee.findMany({ where: { id: { in: [...bal.keys()] } }, orderBy: { code: 'asc' } });
    return emps.map((e) => { const b = bal.get(e.id)!; return { id: e.id, code: e.code, name: e.name, given: b.given / 100, recovered: b.recovered / 100, balance: (b.given - b.recovered) / 100, monthlyRecovery: b.installment / 100 }; });
  }

  @Post('advances')
  @Require('payroll', 'create')
  advance(@Body(new ZodPipe(advanceBody)) b: z.infer<typeof advanceBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    assertNotFuture(b.date);
    return this.prisma.$transaction(async (tx) => {
      const emp = await tx.employee.findFirst({ where: { id: b.employeeId, organizationId: me.organizationId, status: { not: 'LEFT' } } });
      if (!emp) throw new BadRequestException('employeeId: not found');
      const cb = await tx.account.findFirst({ where: { id: b.cashBankId, OR: [{ isCash: true }, { isBank: true }] } });
      if (!cb) throw new BadRequestException('cashBankId: must be a cash or bank account');
      if ((b.mode === 'Cash') !== cb.isCash) throw new BadRequestException(b.mode === 'Cash' ? 'Cash must come from a cash account' : 'Choose a bank account for this mode');
      const je = await this.books.post(tx, { type: 'PAYMENT', date: toDate(b.date), narration: `Advance to ${emp.name}${b.note ? ': ' + b.note : ''}`, userId: me.userId, refType: 'PAYROLL_ADVANCE',
        lines: [{ accountId: await this.books.accountId(tx, 'EMP_ADV'), debit: b.amount }, { accountId: cb.id, credit: b.amount }] });
      const a = await tx.employeeAdvance.create({ data: { employeeId: emp.id, advanceDate: toDate(b.date), amount: b.amount, monthlyRecovery: b.monthlyRecovery, note: b.note ?? null, journalEntryId: je.id, createdById: me.userId } });
      await audit(tx, { userId: me.userId, action: 'EMPLOYEE_ADVANCE', entity: 'employee', entityId: emp.id, newValue: json({ amount: b.amount, voucher: je.number }), ip: req.ip });
      return { id: a.id, voucher: je.number };
    });
  }

  // ───────── Runs ─────────

  private totals(lines: { gross: Prisma.Decimal; pfEmployee: Prisma.Decimal; pfEmployer: Prisma.Decimal; esiEmployee: Prisma.Decimal; esiEmployer: Prisma.Decimal; professionalTax: Prisma.Decimal; tds: Prisma.Decimal; advanceRecovery: Prisma.Decimal; net: Prisma.Decimal }[]) {
    const sum = (k: 'gross' | 'pfEmployee' | 'pfEmployer' | 'esiEmployee' | 'esiEmployer' | 'professionalTax' | 'tds' | 'advanceRecovery' | 'net') => lines.reduce((s, l) => s + toPaise(num(l[k])), 0);
    const t = { gross: sum('gross'), pfEmployee: sum('pfEmployee'), pfEmployer: sum('pfEmployer'), esiEmployee: sum('esiEmployee'), esiEmployer: sum('esiEmployer'), professionalTax: sum('professionalTax'), tds: sum('tds'), advanceRecovery: sum('advanceRecovery'), net: sum('net') };
    return { ...Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v / 100])) as Record<keyof typeof t, number>, employerCost: (t.gross + t.pfEmployer + t.esiEmployer) / 100 };
  }

  @Get('runs')
  @Require('payroll', 'view')
  async runs(@CurrentUser() me: Principal) {
    const rows = await this.prisma.payrollRun.findMany({ where: { organizationId: me.organizationId }, include: { lines: true }, orderBy: [{ month: 'desc' }, { number: 'desc' }] });
    return rows.map((r) => { const t = this.totals(r.lines); return { id: r.id, month: label(r.month), employees: r.lines.length, gross: t.gross, deductions: Math.round((t.gross - t.net) * 100) / 100, net: t.net, employerCost: t.employerCost, status: r.status === 'POSTED' && r.paidAt ? 'PAID' : r.status }; });
  }

  private async fullRun(id: string, orgId: string) {
    const r = await this.prisma.payrollRun.findFirst({ where: { id, organizationId: orgId }, include: { lines: { orderBy: { employeeCode: 'asc' } } } });
    if (!r) throw new NotFoundException('Payroll run not found');
    return r;
  }

  @Get('runs/:id')
  @Require('payroll', 'view')
  async run(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    const r = await this.fullRun(id, me.organizationId);
    const sal = await this.prisma.salaryStructure.findMany({ where: { id: { in: r.lines.map((l) => l.structureId) } } });
    const by = new Map(sal.map((s) => [s.id, s]));
    const v = r.journalEntryId ? (await this.prisma.journalEntry.findUnique({ where: { id: r.journalEntryId }, select: { number: true } }))?.number : null;
    return {
      id: r.id, month: r.month, monthLabel: label(r.month), status: r.status, paid: !!r.paidAt, paidAt: r.paidAt ? fmtDate(r.paidAt) : null, voucher: v, cancelReason: r.cancelReason, totals: this.totals(r.lines),
      lines: r.lines.map((l) => { const s = by.get(l.structureId); return {
        id: l.id, employeeId: l.employeeId, code: l.employeeCode, name: l.employeeName, daysInMonth: l.daysInMonth, daysPaid: num(l.daysPaid), basic: num(l.basic), hra: num(l.hra), otherAllowance: num(l.otherAllowance),
        extraEarnings: num(l.extraEarnings), gross: num(l.gross), pfEmployee: num(l.pfEmployee), pfEmployer: num(l.pfEmployer), esiEmployee: num(l.esiEmployee), esiEmployer: num(l.esiEmployer),
        professionalTax: num(l.professionalTax), tds: num(l.tds), advanceRecovery: num(l.advanceRecovery), net: num(l.net),
        uan: s?.uan ?? '', esiNumber: s?.esiNumber ?? '', pan: s?.pan ?? '', bankAccount: s?.bankAccount ?? '', ifsc: s?.ifsc ?? '' }; }),
    };
  }

  @Post('runs')
  @Require('payroll', 'create')
  create(@Body(new ZodPipe(runBody)) b: z.infer<typeof runBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (b.month > today().slice(0, 7)) throw new BadRequestException('month: payroll cannot be run for a future month');
    return this.attendance.monthSummary(me.organizationId, b.month).then((all) => this.prisma.$transaction(async (tx) => {
      if (await tx.payrollRun.findFirst({ where: { organizationId: me.organizationId, month: b.month, status: { not: 'CANCELLED' } } })) throw new ConflictException(`Payroll for ${label(b.month)} already exists`);
      const cfg = numCfg(await this.settings(tx, me.organizationId));
      const end = monthEnd(b.month); const dim = daysIn(b.month);
      const emps = await tx.employee.findMany({ where: { organizationId: me.organizationId, status: { not: 'LEFT' }, OR: [{ joiningDate: null }, { joiningDate: { lte: toDate(end) } }] }, orderBy: { code: 'asc' } });
      const cur = await this.currentStructures(me.organizationId, end);
      const bal = await this.advanceBalances(tx, me.organizationId);
      const run = await tx.payrollRun.create({ data: { organizationId: me.organizationId, month: b.month, createdById: me.userId } });
      const skipped: string[] = [];
      const att = new Map(all.map((x) => [x.employee.id, x]));
      const unmarked = emps.filter((e) => (att.get(e.id)?.marked ?? 0) > 0 && (att.get(e.id)?.unmarked ?? 0) > 0);
      if (unmarked.length && !b.allowUnmarked) throw new BadRequestException(`Attendance is incomplete for ${unmarked.map((e) => `${e.name} (${att.get(e.id)!.unmarked} days)`).join(', ')}. Mark the missing days, or start payroll again with allowUnmarked to treat them as present.`);
      for (const e of emps) {
        const st = cur.get(e.id);
        if (!st) { skipped.push(e.name); continue; }
        const a = att.get(e.id);
        // Attendance, when marked for this month, decides the days. Otherwise the whole month (less days before joining) is paid.
        const joined = a && a.marked > 0 ? a.payable : e.joiningDate && fmtDate(e.joiningDate).slice(0, 7) === b.month ? dim - Number(fmtDate(e.joiningDate).slice(8)) + 1 : dim;
        const ab = bal.get(e.id); const balance = ab ? ab.given - ab.recovered : 0;
        const c = computeLine(structOf(st), cfg, dim, joined, 0, ab?.installment ?? 0, balance);
        await tx.payrollLine.create({ data: { runId: run.id, employeeId: e.id, employeeCode: e.code, employeeName: e.name, structureId: st.id, daysInMonth: dim, daysPaid: joined, ...this.money(c) } });
      }
      if (!emps.length || skipped.length === emps.length) throw new BadRequestException('No employee has a salary set yet. Set salaries first.');
      await audit(tx, { userId: me.userId, action: 'PAYROLL_RUN_CREATED', entity: 'payroll_run', entityId: run.id, newValue: json({ month: b.month, skipped }), ip: req.ip });
      return { id: run.id, skipped };
    }, { timeout: 30000 }));
  }

  private money(c: ReturnType<typeof computeLine>) {
    return { basic: toRupees(c.basic), hra: toRupees(c.hra), otherAllowance: toRupees(c.otherAllowance), extraEarnings: toRupees(c.extraEarnings), gross: toRupees(c.gross),
      pfEmployee: toRupees(c.pfEmployee), pfEmployer: toRupees(c.pfEmployer), esiEmployee: toRupees(c.esiEmployee), esiEmployer: toRupees(c.esiEmployer),
      professionalTax: toRupees(c.professionalTax), tds: toRupees(c.tds), advanceRecovery: toRupees(c.advanceRecovery), net: toRupees(c.net) };
  }

  @Patch('runs/:id/lines/:lineId')
  @Require('payroll', 'edit')
  async editLine(@Param('id', ParseUUIDPipe) id: string, @Param('lineId', ParseUUIDPipe) lineId: string, @Body(new ZodPipe(lineBody)) b: z.infer<typeof lineBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const run = await tx.payrollRun.findFirst({ where: { id, organizationId: me.organizationId } });
      if (!run) throw new NotFoundException('Payroll run not found');
      if (run.status !== 'DRAFT') throw new BadRequestException('Only a draft payroll can be changed');
      const l = await tx.payrollLine.findFirst({ where: { id: lineId, runId: id } });
      if (!l) throw new NotFoundException('Line not found');
      const st = await tx.salaryStructure.findUniqueOrThrow({ where: { id: l.structureId } });
      const bal = (await this.advanceBalances(tx, me.organizationId)).get(l.employeeId);
      const balance = bal ? bal.given - bal.recovered : 0;
      const c = computeLine(structOf(st), numCfg(await this.settings(tx, me.organizationId)), l.daysInMonth, b.daysPaid ?? num(l.daysPaid),
        toPaise(b.extraEarnings ?? num(l.extraEarnings)), b.advanceRecovery !== undefined ? toPaise(b.advanceRecovery) : (bal?.installment ?? 0), balance);
      await tx.payrollLine.update({ where: { id: lineId }, data: { daysPaid: b.daysPaid ?? num(l.daysPaid), ...this.money(c) } });
      await audit(tx, { userId: me.userId, action: 'PAYROLL_LINE_EDITED', entity: 'payroll_run', entityId: id, newValue: json({ employee: l.employeeName, ...b }), ip: req.ip });
      return { net: toRupees(c.net) };
    }).catch((e) => { if (e instanceof RangeError) throw new BadRequestException(e.message); throw e; });
  }

  @Delete('runs/:id')
  @Require('payroll', 'edit')
  async discard(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const run = await tx.payrollRun.findFirst({ where: { id, organizationId: me.organizationId } });
      if (!run) throw new NotFoundException('Payroll run not found');
      if (run.status !== 'DRAFT') throw new BadRequestException('Only a draft payroll can be discarded');
      await tx.payrollLine.deleteMany({ where: { runId: id } });
      await tx.payrollRun.delete({ where: { id } });
      await audit(tx, { userId: me.userId, action: 'PAYROLL_RUN_DISCARDED', entity: 'payroll_run', entityId: id, newValue: json({ month: run.month }), ip: req.ip });
      return { ok: true };
    });
  }

  /** Posts the month's salary to the books. After this the figures are fixed. */
  @Post('runs/:id/post')
  @Require('payroll', 'approve')
  post(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const run = await tx.payrollRun.findFirst({ where: { id, organizationId: me.organizationId }, include: { lines: true } });
      if (!run) throw new NotFoundException('Payroll run not found');
      if (run.status !== 'DRAFT') throw new BadRequestException('This payroll is already posted or cancelled');
      if (!run.lines.length) throw new BadRequestException('There are no employees in this payroll');
      const t = this.totals(run.lines); const p = (v: number) => toPaise(v);
      const A = (k: string) => this.books.accountId(tx, k);
      const lines: Line[] = [
        { accountId: await A('SALARY_EXP'), debit: t.gross },
        ...(t.pfEmployer + t.esiEmployer > 0 ? [{ accountId: await A('STAT_EXP'), debit: toRupees(p(t.pfEmployer) + p(t.esiEmployer)) }] : []),
        { accountId: await A('SALARY_PAY'), credit: t.net },
        ...(t.pfEmployee + t.pfEmployer > 0 ? [{ accountId: await A('PF_PAY'), credit: toRupees(p(t.pfEmployee) + p(t.pfEmployer)) }] : []),
        ...(t.esiEmployee + t.esiEmployer > 0 ? [{ accountId: await A('ESI_PAY'), credit: toRupees(p(t.esiEmployee) + p(t.esiEmployer)) }] : []),
        ...(t.professionalTax > 0 ? [{ accountId: await A('PT_PAY'), credit: t.professionalTax }] : []),
        ...(t.tds > 0 ? [{ accountId: await A('TDS_SAL_PAY'), credit: t.tds }] : []),
        ...(t.advanceRecovery > 0 ? [{ accountId: await A('EMP_ADV'), credit: t.advanceRecovery }] : []),
      ];
      const end = monthEnd(run.month); const date = end > today() ? today() : end;
      const je = await this.books.post(tx, { type: 'JOURNAL', date: toDate(date), narration: `Salary for ${label(run.month)}`, userId: me.userId, refType: 'PAYROLL', refId: run.id, lines });
      await tx.payrollRun.update({ where: { id }, data: { status: 'POSTED', journalEntryId: je.id, postedById: me.userId, postedAt: new Date() } });
      await audit(tx, { userId: me.userId, action: 'PAYROLL_POSTED', entity: 'payroll_run', entityId: id, newValue: json({ month: run.month, voucher: je.number, net: t.net }), ip: req.ip });
      return { voucher: je.number, net: t.net };
    });
  }

  @Post('runs/:id/pay')
  @Require('payroll', 'approve')
  pay(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(payBody)) b: z.infer<typeof payBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    assertNotFuture(b.date);
    return this.prisma.$transaction(async (tx) => {
      const run = await tx.payrollRun.findFirst({ where: { id, organizationId: me.organizationId }, include: { lines: true } });
      if (!run) throw new NotFoundException('Payroll run not found');
      if (run.status !== 'POSTED') throw new BadRequestException('Post the payroll before paying it');
      if (run.paidAt) throw new BadRequestException('Salary for this month is already paid');
      const cb = await tx.account.findFirst({ where: { id: b.cashBankId, OR: [{ isCash: true }, { isBank: true }] } });
      if (!cb) throw new BadRequestException('cashBankId: must be a cash or bank account');
      if ((b.mode === 'Cash') !== cb.isCash) throw new BadRequestException(b.mode === 'Cash' ? 'Cash must come from a cash account' : 'Choose a bank account for this mode');
      const net = this.totals(run.lines).net;
      const je = await this.books.post(tx, { type: 'PAYMENT', date: toDate(b.date), narration: `Salary paid for ${label(run.month)} (${b.mode})`, userId: me.userId, refType: 'PAYROLL', refId: run.id,
        lines: [{ accountId: await this.books.accountId(tx, 'SALARY_PAY'), debit: net }, { accountId: cb.id, credit: net }] });
      await tx.payrollRun.update({ where: { id }, data: { paymentEntryId: je.id, paidAt: toDate(b.date) } });
      await audit(tx, { userId: me.userId, action: 'PAYROLL_PAID', entity: 'payroll_run', entityId: id, newValue: json({ voucher: je.number, net }), ip: req.ip });
      return { voucher: je.number, net };
    });
  }

  /** Cancelling reverses the salary entry, and the payment too if it was made. Statutory dues already paid need their own reversal. */
  @Post('runs/:id/cancel')
  @Require('payroll', 'approve')
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonBody)) b: z.infer<typeof reasonBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const run = await tx.payrollRun.findFirst({ where: { id, organizationId: me.organizationId } });
      if (!run) throw new NotFoundException('Payroll run not found');
      if (run.status !== 'POSTED') throw new BadRequestException('Only a posted payroll can be cancelled');
      for (const eid of [run.paymentEntryId, run.journalEntryId]) {
        if (!eid) continue;
        const e = await tx.journalEntry.findUniqueOrThrow({ where: { id: eid }, include: { lines: true } });
        await this.books.post(tx, { type: 'REVERSAL', date: toDate(today()), narration: `Cancellation of payroll ${label(run.month)}: ${b.reason}`, userId: me.userId, refType: 'PAYROLL', refId: run.id, reversalOfId: e.id,
          lines: e.lines.map((l) => ({ accountId: l.accountId, debit: num(l.credit), credit: num(l.debit) })) });
      }
      await tx.payrollRun.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: b.reason } });
      await audit(tx, { userId: me.userId, action: 'PAYROLL_CANCELLED', entity: 'payroll_run', entityId: id, newValue: json({ reason: b.reason }), ip: req.ip });
      return { status: 'CANCELLED' };
    });
  }

  @Get('runs/:id/payslip/:employeeId')
  @Require('payroll', 'view')
  async payslip(@Param('id', ParseUUIDPipe) id: string, @Param('employeeId', ParseUUIDPipe) employeeId: string, @CurrentUser() me: Principal, @Res() res: Response) {
    const r = await this.fullRun(id, me.organizationId);
    const l = r.lines.find((x) => x.employeeId === employeeId);
    if (!l) throw new NotFoundException('Payslip not found');
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: me.organizationId } });
    const emp = await this.prisma.employee.findUniqueOrThrow({ where: { id: employeeId } });
    const s = await this.prisma.salaryStructure.findUnique({ where: { id: l.structureId } });
    const inr = (n: Prisma.Decimal | number) => Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const chunks: Buffer[] = []; doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((ok) => doc.on('end', () => ok(Buffer.concat(chunks))));
    doc.font('Helvetica-Bold').fontSize(14).text(org.name, { align: 'center' }).fontSize(11).text(`Payslip for ${label(r.month)}`, { align: 'center' });
    if (r.status === 'CANCELLED') doc.fillColor('#b91c1c').text('CANCELLED', { align: 'center' }).fillColor('#000');
    if (r.status === 'DRAFT') doc.fillColor('#92400e').fontSize(9).text('DRAFT (not yet posted)', { align: 'center' }).fillColor('#000');
    doc.moveDown().font('Helvetica').fontSize(10).text(`Employee: ${l.employeeName} (${l.employeeCode})`).text(`Designation: ${emp.designation ?? ''}`)
      .text(`Days paid: ${Number(l.daysPaid)} of ${l.daysInMonth}`).text(`UAN: ${s?.uan ?? emp.uan ?? '-'}    ESI no.: ${s?.esiNumber ?? emp.esiNumber ?? '-'}    PAN: ${s?.pan ?? emp.panNumber ?? '-'}`);
    const row = (a: string, b: string, c: string, d: string, bold = false) => { doc.font(bold ? 'Helvetica-Bold' : 'Helvetica'); const y = doc.y; doc.text(a, 40, y, { width: 170 }); doc.text(b, 215, y, { width: 90, align: 'right' }); doc.text(c, 325, y, { width: 150 }); doc.text(d, 470, y, { width: 85, align: 'right' }); doc.moveDown(0.4); };
    doc.moveDown(); row('Earnings', 'Amount', 'Deductions', 'Amount', true);
    const ded: [string, Prisma.Decimal][] = [['Provident fund', l.pfEmployee], ['ESI', l.esiEmployee], ['Professional tax', l.professionalTax], ['Income tax (TDS)', l.tds], ['Advance recovery', l.advanceRecovery]];
    const earn: [string, Prisma.Decimal][] = [['Basic', l.basic], ['House rent allowance', l.hra], ['Other allowance', l.otherAllowance], ['Overtime, bonus and other', l.extraEarnings]];
    for (let i = 0; i < 5; i++) row(earn[i]?.[0] ?? '', earn[i] ? inr(earn[i][1]) : '', ded[i][0], inr(ded[i][1]));
    doc.moveDown(0.5); row('Gross pay', inr(l.gross), 'Total deductions', inr(Number(l.gross) - Number(l.net)), true);
    doc.moveDown().font('Helvetica-Bold').fontSize(12).text(`Net pay: Rs ${inr(l.net)}`);
    doc.moveDown().font('Helvetica').fontSize(9).text(`Employer contribution (not deducted from pay): PF Rs ${inr(l.pfEmployer)}, ESI Rs ${inr(l.esiEmployer)}`);
    doc.moveDown(2).fontSize(8).text('This is a computer generated payslip.');
    doc.end(); const buf = await done;
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="payslip-${l.employeeCode}-${r.month}.pdf"`, 'Content-Length': String(buf.length) }).end(buf);
  }

  /** Running totals of what is owed to PF, ESI, professional tax and income tax authorities, from the ledger. */
  @Get('dues')
  @Require('payroll', 'view')
  async dues(@Query(new ZodPipe(z.object({ to: isoDate.optional() }))) q: { to?: string }) {
    const to = toDate(q.to ?? today());
    const rows = await this.prisma.$queryRaw<{ k: string; name: string; bal: number }[]>`
      SELECT a.system_key AS k, a.name, CAST(COALESCE(SUM(l.credit - l.debit),0) AS DOUBLE) AS bal
      FROM accounts a LEFT JOIN (journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.entry_date <= ${to}) ON l.account_id = a.id
      WHERE a.system_key IN ('SALARY_PAY','PF_PAY','ESI_PAY','PT_PAY','TDS_SAL_PAY') GROUP BY a.system_key, a.name, a.code ORDER BY a.code`;
    return rows.map((r) => ({ id: r.k, account: r.name, owed: Math.round(r.bal * 100) / 100 }));
  }
}
