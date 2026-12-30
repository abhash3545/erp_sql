import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { z } from 'zod';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { type Mark, workingDays } from './attendance.logic';
import { AttendanceService } from './attendance.service';
import { today } from '../common/dates';
import { dateOrBlank as d } from '../common/util';

const iso = z.iso.date();
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must look like 2026-12');
const typeBody = z.strictObject({ code: z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z0-9]{1,10}$/)), name: z.string().trim().min(1).max(60), daysPerYear: z.coerce.number().min(0).max(366), isPaid: z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]) });
const requestBody = z.strictObject({ leaveTypeId: z.uuid(), fromDate: iso, toDate: iso, halfDay: z.boolean().optional(), reason: z.string().trim().min(3).max(300) });
const decideBody = z.strictObject({ decision: z.enum(['APPROVED', 'REJECTED']), note: z.string().trim().max(300).optional() });
const markBody = z.strictObject({ date: iso, entries: z.array(z.strictObject({ employeeId: z.uuid(), status: z.enum(['P', 'A', 'HD', 'L', 'LWP']).nullable() })).min(1).max(500) });
const holidayBody = z.strictObject({ date: iso, name: z.string().trim().min(1).max(100) });
const DEFAULT_TYPES = [['CL', 'Casual leave', 12, true], ['SL', 'Sick leave', 7, true], ['EL', 'Earned leave', 15, true], ['LWP', 'Leave without pay', 0, false]] as const;

const dt = (s: string) => new Date(`${s}T00:00:00Z`);

@Controller()
export class AttendanceController {
  constructor(private readonly prisma: PrismaService, private readonly svc: AttendanceService) {}
  private setup = (orgId: string) => this.svc.setup(orgId);
  private monthSummary = (orgId: string, m: string, ids?: string[]) => this.svc.monthSummary(orgId, m, ids);

  private can = (me: Principal, a: string) => me.isOwner || me.permissions.includes(`attendance.${a}`);

  private async types(orgId: string) {
    if (!(await this.prisma.leaveType.count({ where: { organizationId: orgId } }))) {
      await this.prisma.leaveType.createMany({ data: DEFAULT_TYPES.map(([code, name, daysPerYear, isPaid]) => ({ organizationId: orgId, code, name, daysPerYear, isPaid })), skipDuplicates: true });
    }
    return this.prisma.leaveType.findMany({ where: { organizationId: orgId }, orderBy: { code: 'asc' } });
  }

  // ───────── Leave types and holidays ─────────
  @Get('leave/types')
  async leaveTypes(@CurrentUser() me: Principal) {
    return (await this.types(me.organizationId)).map((t) => ({ id: t.id, code: t.code, name: t.name, daysPerYear: Number(t.daysPerYear), isPaid: t.isPaid, isActive: t.isActive }));
  }

  @Post('leave/types')
  @Require('attendance', 'edit')
  async addType(@Body(new ZodPipe(typeBody)) b: z.infer<typeof typeBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    await this.types(me.organizationId);
    if (await this.prisma.leaveType.findUnique({ where: { organizationId_code: { organizationId: me.organizationId, code: b.code } } })) throw new BadRequestException('code: this leave code already exists');
    const t = await this.prisma.leaveType.create({ data: { organizationId: me.organizationId, ...b } });
    await audit(this.prisma, { userId: me.userId, action: 'LEAVE_TYPE_CREATED', entity: 'leave_type', entityId: t.id, newValue: b, ip: req.ip });
    return { id: t.id };
  }

  @Patch('leave/types/:id')
  @Require('attendance', 'edit')
  async editType(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(typeBody.partial().extend({ isActive: z.boolean().optional() }))) b: Record<string, unknown>, @CurrentUser() me: Principal, @Req() req: Request) {
    const t = await this.prisma.leaveType.findFirst({ where: { id, organizationId: me.organizationId } });
    if (!t) throw new NotFoundException('Leave type not found');
    await this.prisma.leaveType.update({ where: { id }, data: b });
    await audit(this.prisma, { userId: me.userId, action: 'LEAVE_TYPE_UPDATED', entity: 'leave_type', entityId: id, newValue: b as Prisma.InputJsonObject, ip: req.ip });
    return { id };
  }

  @Get('holidays')
  async holidays(@CurrentUser() me: Principal) {
    return (await this.prisma.holiday.findMany({ where: { organizationId: me.organizationId }, orderBy: { holidayDate: 'desc' } })).map((h) => ({ id: h.id, date: d(h.holidayDate), name: h.name }));
  }
  @Post('holidays')
  @Require('attendance', 'edit')
  async addHoliday(@Body(new ZodPipe(holidayBody)) b: z.infer<typeof holidayBody>, @CurrentUser() me: Principal) {
    if (await this.prisma.holiday.findUnique({ where: { organizationId_holidayDate: { organizationId: me.organizationId, holidayDate: dt(b.date) } } })) throw new BadRequestException('date: a holiday is already set on this date');
    return { id: (await this.prisma.holiday.create({ data: { organizationId: me.organizationId, holidayDate: dt(b.date), name: b.name } })).id };
  }
  @Delete('holidays/:id')
  @Require('attendance', 'edit')
  @HttpCode(204)
  async removeHoliday(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    await this.prisma.holiday.deleteMany({ where: { id, organizationId: me.organizationId } });
  }

  // ───────── Balances and requests ─────────
  private async balances(employeeId: string, orgId: string, year: number) {
    const types = await this.types(orgId);
    const reqs = await this.prisma.leaveRequest.findMany({ where: { employeeId, status: { in: ['APPROVED', 'PENDING'] }, fromDate: { gte: dt(`${year}-01-01`), lte: dt(`${year}-12-31`) } } });
    return types.filter((t) => t.isActive).map((t) => {
      const sum = (st: string) => reqs.filter((r) => r.leaveTypeId === t.id && r.status === st).reduce((s, r) => s + Number(r.days), 0);
      const entitled = Number(t.daysPerYear), used = sum('APPROVED'), pending = sum('PENDING');
      return { leaveTypeId: t.id, code: t.code, leave: t.name, isPaid: t.isPaid, entitled, used, pending, remaining: t.daysPerYear.gt(0) ? entitled - used - pending : null };
    });
  }

  @Get('leave/balances')
  async myBalances(@Query('employeeId') employeeId: string | undefined, @Query('year') year: string | undefined, @CurrentUser() me: Principal) {
    const id = employeeId ?? me.employeeId;
    if (id !== me.employeeId && !this.can(me, 'view')) throw new ForbiddenException('You can only see your own balance');
    const y = Number(year ?? today().slice(0, 4));
    return this.balances(id, me.organizationId, y);
  }

  private shapeRequest(r: Prisma.LeaveRequestGetPayload<object>, names: Map<string, string>, types: Map<string, string>) {
    return { id: r.id, employee: names.get(r.employeeId) ?? '', employeeId: r.employeeId, leave: types.get(r.leaveTypeId) ?? '', from: d(r.fromDate), to: d(r.toDate), days: Number(r.days), halfDay: r.halfDay, reason: r.reason, status: r.status, note: r.decisionNote ?? '' };
  }

  @Get('leave/requests')
  async requests(@Query('scope') scope: string | undefined, @CurrentUser() me: Principal) {
    let where: Prisma.LeaveRequestWhereInput;
    if (scope === 'team') {
      const team = await this.prisma.employee.findMany({ where: { organizationId: me.organizationId, ...(this.can(me, 'approve') ? {} : { reportingManagerId: me.employeeId }) }, select: { id: true } });
      where = { employeeId: { in: team.map((t) => t.id) } };
    } else where = { employeeId: me.employeeId };
    const rows = await this.prisma.leaveRequest.findMany({ where, orderBy: [{ createdAt: 'desc' }], take: 300 });
    const emps = await this.prisma.employee.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.employeeId))] } }, select: { id: true, name: true } });
    const types = await this.prisma.leaveType.findMany({ where: { organizationId: me.organizationId } });
    return rows.map((r) => this.shapeRequest(r, new Map(emps.map((e) => [e.id, e.name])), new Map(types.map((t) => [t.id, t.name]))));
  }

  @Post('leave/requests')
  async request(@Body(new ZodPipe(requestBody)) b: z.infer<typeof requestBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (b.toDate < b.fromDate) throw new BadRequestException('toDate: cannot be before the first day');
    if (b.halfDay && b.fromDate !== b.toDate) throw new BadRequestException('halfDay: a half day can only be for a single date');
    if (b.fromDate < new Date(Date.now() - 31 * 86_400_000).toISOString().slice(0, 10)) throw new BadRequestException('fromDate: leave cannot be applied for more than 31 days back');
    if (b.toDate > new Date(Date.now() + 366 * 86_400_000).toISOString().slice(0, 10)) throw new BadRequestException('toDate: too far ahead');
    const type = await this.prisma.leaveType.findFirst({ where: { id: b.leaveTypeId, organizationId: me.organizationId, isActive: true } });
    if (!type) throw new BadRequestException('leaveTypeId: unknown leave type');
    const { weeklyOff, holidays } = await this.setup(me.organizationId);
    const days = workingDays(b.fromDate, b.toDate, weeklyOff, holidays).length * (b.halfDay ? 0.5 : 1);
    if (days <= 0) throw new BadRequestException('These dates are all weekly offs or holidays, no leave is needed');
    const clash = await this.prisma.leaveRequest.findFirst({ where: { employeeId: me.employeeId, status: { in: ['PENDING', 'APPROVED'] }, fromDate: { lte: dt(b.toDate) }, toDate: { gte: dt(b.fromDate) } } });
    if (clash) throw new BadRequestException('You already have leave applied for some of these dates');
    if (type.daysPerYear.gt(0)) {
      const bal = (await this.balances(me.employeeId, me.organizationId, Number(b.fromDate.slice(0, 4)))).find((x) => x.leaveTypeId === type.id);
      if (bal && bal.remaining! < days) throw new BadRequestException(`leaveTypeId: only ${bal.remaining} day(s) of ${type.name} left. Apply for leave without pay for the rest.`);
    }
    const r = await this.prisma.leaveRequest.create({ data: { employeeId: me.employeeId, leaveTypeId: type.id, fromDate: dt(b.fromDate), toDate: dt(b.toDate), days, halfDay: !!b.halfDay, reason: b.reason } });
    await audit(this.prisma, { userId: me.userId, action: 'LEAVE_REQUESTED', entity: 'employee', entityId: me.employeeId, newValue: { from: b.fromDate, to: b.toDate, days, type: type.code }, ip: req.ip });
    return { id: r.id, days };
  }

  @Post('leave/requests/:id/decide')
  async decide(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(decideBody)) b: z.infer<typeof decideBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.leaveRequest.findUnique({ where: { id } });
      const emp = r && (await tx.employee.findFirst({ where: { id: r.employeeId, organizationId: me.organizationId } }));
      if (!r || !emp) throw new NotFoundException('Leave request not found');
      if (r.employeeId === me.employeeId) throw new ForbiddenException('You cannot decide your own leave');
      if (!this.can(me, 'approve') && emp.reportingManagerId !== me.employeeId) throw new ForbiddenException('Only the reporting manager or someone with approval rights can decide this');
      if (r.status !== 'PENDING') throw new BadRequestException(`This request is already ${r.status.toLowerCase()}`);
      if (b.decision === 'REJECTED' && !b.note) throw new BadRequestException('note: please give a reason for rejecting');
      if (b.decision === 'APPROVED') {
        const type = await tx.leaveType.findUniqueOrThrow({ where: { id: r.leaveTypeId } });
        const { weeklyOff, holidays } = await this.setup(me.organizationId);
        const lock = await tx.payrollRun.findMany({ where: { organizationId: me.organizationId, status: 'POSTED' }, select: { month: true } });
        const locked = new Set(lock.map((x) => x.month));
        const days = workingDays(d(r.fromDate), d(r.toDate), weeklyOff, holidays);
        if (days.some((x) => locked.has(x.slice(0, 7)))) throw new BadRequestException('Payroll for one of these months is already posted. Ask the Accounts Manager to cancel it first.');
        const status: Mark = r.halfDay ? (type.isPaid ? 'P' : 'HD') : type.isPaid ? 'L' : 'LWP';
        for (const day of days) {
          await tx.attendance.upsert({ where: { employeeId_workDate: { employeeId: r.employeeId, workDate: dt(day) } }, create: { employeeId: r.employeeId, workDate: dt(day), status, note: `leave:${r.id}`, markedBy: me.userId }, update: { status, note: `leave:${r.id}`, markedBy: me.userId, updatedAt: new Date() } });
        }
      }
      await tx.leaveRequest.update({ where: { id }, data: { status: b.decision, decidedBy: me.userId, decidedAt: new Date(), decisionNote: b.note ?? null } });
      await audit(tx, { userId: me.userId, action: `LEAVE_${b.decision}`, entity: 'employee', entityId: r.employeeId, newValue: { requestId: id, note: b.note ?? null }, ip: req.ip });
      return { status: b.decision };
    });
  }

  @Post('leave/requests/:id/cancel')
  async cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.leaveRequest.findFirst({ where: { id, employeeId: me.employeeId } });
      if (!r) throw new NotFoundException('Leave request not found');
      if (r.status === 'APPROVED' && d(r.fromDate) <= today()) throw new BadRequestException('Leave that has already started cannot be cancelled here. Ask the Accounts Manager to correct the attendance.');
      if (!['PENDING', 'APPROVED'].includes(r.status)) throw new BadRequestException(`This request is already ${r.status.toLowerCase()}`);
      if (r.status === 'APPROVED') await tx.attendance.deleteMany({ where: { employeeId: r.employeeId, note: `leave:${r.id}` } });
      await tx.leaveRequest.update({ where: { id }, data: { status: 'CANCELLED', decidedAt: new Date() } });
      await audit(tx, { userId: me.userId, action: 'LEAVE_CANCELLED', entity: 'employee', entityId: me.employeeId, newValue: { requestId: id }, ip: req.ip });
      return { status: 'CANCELLED' };
    });
  }

  // ───────── Daily marking and monthly summary ─────────
  @Get('attendance')
  @Require('attendance', 'view')
  async day(@Query('date') date: string | undefined, @CurrentUser() me: Principal) {
    const day = z.iso.date().catch(today()).parse(date ?? today());
    const { weeklyOff, holidays } = await this.setup(me.organizationId);
    const emps = await this.prisma.employee.findMany({ where: { organizationId: me.organizationId, status: { not: 'LEFT' }, OR: [{ joiningDate: null }, { joiningDate: { lte: dt(day) } }] }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true } });
    const marks = await this.prisma.attendance.findMany({ where: { workDate: dt(day), employeeId: { in: emps.map((e) => e.id) } } });
    const by = new Map(marks.map((m) => [m.employeeId, m]));
    const off = new Date(`${day}T00:00:00Z`).getUTCDay() === weeklyOff ? 'Weekly off' : holidays.has(day) ? 'Holiday' : '';
    return { date: day, off, rows: emps.map((e) => ({ employeeId: e.id, code: e.code, name: e.name, status: by.get(e.id)?.status ?? '', onLeave: by.get(e.id)?.note?.startsWith('leave:') ?? false })) };
  }

  @Put('attendance')
  @Require('attendance', 'create')
  async mark(@Body(new ZodPipe(markBody)) b: z.infer<typeof markBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (b.date > today()) throw new BadRequestException('date: attendance cannot be marked for a future date');
    return this.prisma.$transaction(async (tx) => {
      if (await tx.payrollRun.findFirst({ where: { organizationId: me.organizationId, month: b.date.slice(0, 7), status: 'POSTED' } })) throw new BadRequestException('Payroll for this month is already posted, attendance is locked');
      const ids = [...new Set(b.entries.map((e) => e.employeeId))];
      if ((await tx.employee.count({ where: { id: { in: ids }, organizationId: me.organizationId } })) !== ids.length) throw new BadRequestException('entries: an employee was not found');
      for (const e of b.entries) {
        const key = { employeeId_workDate: { employeeId: e.employeeId, workDate: dt(b.date) } };
        const existing = await tx.attendance.findUnique({ where: key });
        if (existing?.note?.startsWith('leave:') && e.status !== existing.status) throw new BadRequestException('One person is on approved leave on this date. Cancel the leave first.');
        if (e.status === null) await tx.attendance.deleteMany({ where: { employeeId: e.employeeId, workDate: dt(b.date) } });
        else await tx.attendance.upsert({ where: key, create: { employeeId: e.employeeId, workDate: dt(b.date), status: e.status, markedBy: me.userId }, update: { status: e.status, markedBy: me.userId, updatedAt: new Date() } });
      }
      await audit(tx, { userId: me.userId, action: 'ATTENDANCE_MARKED', entity: 'attendance', entityId: me.organizationId, newValue: { date: b.date, count: b.entries.length }, ip: req.ip });
      return { saved: b.entries.length };
    });
  }

  @Get('attendance/summary')
  @Require('attendance', 'view')
  async summary(@Query('month', new ZodPipe(month)) m: string, @CurrentUser() me: Principal) {
    return (await this.monthSummary(me.organizationId, m)).map((s) => ({ id: s.employee.id, code: s.employee.code, name: s.employee.name, present: s.present, absent: s.absent, halfDay: s.halfDay, paidLeave: s.paidLeave, unpaidLeave: s.unpaidLeave, weeklyOff: s.weeklyOff, holidays: s.holidays, unmarked: s.unmarked, payableDays: s.marked ? s.payable : null }));
  }

  @Get('attendance/mine')
  async mine(@Query('month', new ZodPipe(month)) m: string, @CurrentUser() me: Principal) {
    const rows = await this.prisma.attendance.findMany({ where: { employeeId: me.employeeId, workDate: { gte: dt(`${m}-01`), lte: dt(`${m}-31`) } }, orderBy: { workDate: 'asc' } });
    const s = (await this.monthSummary(me.organizationId, m, [me.employeeId]))[0];
    return { days: rows.map((r) => ({ date: d(r.workDate), status: r.status })), summary: s ? { present: s.present, absent: s.absent, halfDay: s.halfDay, paidLeave: s.paidLeave, unpaidLeave: s.unpaidLeave, unmarked: s.unmarked } : null };
  }
}
