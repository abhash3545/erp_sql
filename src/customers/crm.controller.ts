import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { z } from 'zod';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { fmtDate, today } from '../common/dates';
import { assertGstinMatchesState } from '../common/json';
import { email, gstin, mobile, required, stateCode } from '../common/schemas';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { dateOrBlank as d, NONE } from '../common/util';

const blank = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const cell = <T extends z.ZodType>(s: T) => z.preprocess(blank, s.optional());
const CATEGORY: Record<string, 'DEALER' | 'DISTRIBUTOR' | 'FARMER' | 'RETAILER'> = { dealer: 'DEALER', distributor: 'DISTRIBUTOR', farmer: 'FARMER', 'poultry farmer': 'FARMER', retailer: 'RETAILER', 'retailer / feed shop': 'RETAILER', 'feed shop': 'RETAILER' };
const importRow = z.object({
  name: required(200), businessName: required(200), mobile, address: required(500), district: required(100), stateCode,
  category: z.string().transform((v) => CATEGORY[v.trim().toLowerCase()] ?? v.trim().toUpperCase()).pipe(z.enum(['DEALER', 'DISTRIBUTOR', 'FARMER', 'RETAILER'])),
  contactPerson: cell(z.string().trim().max(200)), email: cell(email), gstin: cell(gstin), territory: cell(z.string().trim().max(100)),
  executiveCode: cell(z.string().trim().max(20)),
});
const importBody = z.strictObject({ dryRun: z.boolean().optional(), rows: z.array(z.record(z.string(), z.unknown())).min(1).max(500) });
const addrBody = z.strictObject({ label: z.string().trim().min(1).max(60), address: required(500), district: z.string().trim().max(100).optional(), stateCode, contactName: z.string().trim().max(100).optional(), mobile: z.preprocess(blank, mobile.optional()), isDefault: z.boolean().optional(), isActive: z.boolean().optional() });
const taskBody = z.strictObject({ title: required(200), notes: z.string().trim().max(1000).optional(), dueDate: z.iso.date(), customerId: z.uuid().optional(), assignedTo: z.uuid().optional() });

@Controller('crm')
export class CrmController {
  constructor(private readonly prisma: PrismaService) {}

  private scope(me: Principal): Prisma.CustomerWhereInput {
    const w: Prisma.CustomerWhereInput = { organizationId: me.organizationId };
    if (me.role === 'Outlet Manager') w.locationId = me.locationId ?? NONE;
    return w;
  }

  // ───────── Import from a spreadsheet ─────────
  /** The page reads the CSV and sends rows. Nothing is saved unless every row is valid. `dryRun` only checks. */
  @Post('import')
  @Require('customers', 'create')
  async import(@Body(new ZodPipe(importBody)) b: z.infer<typeof importBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    const errors: { row: number; message: string }[] = [];
    const good: { row: number; v: z.infer<typeof importRow> }[] = [];
    const execs = new Map((await this.prisma.employee.findMany({ where: { organizationId: me.organizationId }, select: { id: true, code: true } })).map((e) => [e.code.toUpperCase(), e.id]));
    const seenMobile = new Set<string>(), seenGstin = new Set<string>();
    b.rows.forEach((raw, i) => {
      const r = importRow.safeParse(raw);
      if (!r.success) return void errors.push({ row: i + 1, message: r.error.issues.map((x) => `${x.path.join('.') || 'row'}: ${x.message}`).join('; ') });
      const v = r.data;
      try { assertGstinMatchesState(v.gstin, v.stateCode); } catch (e) { return void errors.push({ row: i + 1, message: (e as Error).message }); }
      if (v.executiveCode && !execs.has(v.executiveCode.toUpperCase())) return void errors.push({ row: i + 1, message: `executiveCode: no employee with ID ${v.executiveCode}` });
      if (seenMobile.has(v.mobile)) return void errors.push({ row: i + 1, message: 'mobile: repeated in this file' });
      if (v.gstin && seenGstin.has(v.gstin)) return void errors.push({ row: i + 1, message: 'gstin: repeated in this file' });
      seenMobile.add(v.mobile); if (v.gstin) seenGstin.add(v.gstin);
      good.push({ row: i + 1, v });
    });
    if (good.length) {
      const dup = await this.prisma.customer.findMany({ where: { organizationId: me.organizationId, OR: [{ mobile: { in: good.map((g) => g.v.mobile) } }, { gstin: { in: good.flatMap((g) => (g.v.gstin ? [g.v.gstin] : [])) } }] }, select: { mobile: true, gstin: true, businessName: true } });
      for (const g of good) { const x = dup.find((c) => c.mobile === g.v.mobile || (g.v.gstin && c.gstin === g.v.gstin)); if (x) errors.push({ row: g.row, message: `already exists as ${x.businessName} (same mobile or GSTIN)` }); }
    }
    errors.sort((a, c) => a.row - c.row);
    if (errors.length) { if (b.dryRun) return { valid: good.length - new Set(errors.map((e) => e.row)).size, errors }; throw new BadRequestException({ message: `${errors.length} row(s) have problems. Nothing was imported.`, errors }); }
    if (b.dryRun) return { valid: good.length, errors: [] };
    await this.prisma.$transaction(async (tx) => {
      for (const { v } of good) {
        const { executiveCode, ...data } = v;
        await tx.customer.create({ data: { ...data, organizationId: me.organizationId, assignedExecutiveId: executiveCode ? execs.get(executiveCode.toUpperCase()) : me.role === 'Sales Executive' ? me.employeeId : null } });
      }
      await audit(tx, { userId: me.userId, action: 'CUSTOMERS_IMPORTED', entity: 'customer', entityId: me.organizationId, newValue: { count: good.length }, ip: req.ip });
    });
    return { created: good.length };
  }

  // ───────── Shipping addresses ─────────
  private async customer(id: string, me: Principal) {
    const c = await this.prisma.customer.findFirst({ where: { id, ...this.scope(me) } });
    if (!c) throw new NotFoundException('Customer not found');
    return c;
  }
  private addr = (a: Prisma.CustomerAddressGetPayload<object>) => ({ id: a.id, label: a.label, address: a.address, district: a.district ?? '', stateCode: a.stateCode, contactName: a.contactName ?? '', mobile: a.mobile ?? '', isDefault: a.isDefault, isActive: a.isActive });

  @Get('customers/:id/addresses')
  @Require('customers', 'view')
  async addresses(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    await this.customer(id, me);
    return (await this.prisma.customerAddress.findMany({ where: { customerId: id }, orderBy: [{ isDefault: 'desc' }, { label: 'asc' }] })).map(this.addr);
  }

  @Post('customers/:id/addresses')
  @Require('customers', 'edit')
  async addAddress(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(addrBody.omit({ isActive: true }))) b: z.infer<typeof addrBody>, @CurrentUser() me: Principal) {
    await this.customer(id, me);
    return this.prisma.$transaction(async (tx) => {
      if (b.isDefault) await tx.customerAddress.updateMany({ where: { customerId: id, isDefault: true }, data: { isDefault: false } });
      const a = await tx.customerAddress.create({ data: { customerId: id, label: b.label, address: b.address, district: b.district ?? null, stateCode: b.stateCode, contactName: b.contactName ?? null, mobile: b.mobile ?? null, isDefault: !!b.isDefault } });
      return this.addr(a);
    });
  }

  @Patch('addresses/:aid')
  @Require('customers', 'edit')
  async editAddress(@Param('aid', ParseUUIDPipe) aid: string, @Body(new ZodPipe(addrBody.partial())) b: Partial<z.infer<typeof addrBody>>, @CurrentUser() me: Principal) {
    const a = await this.prisma.customerAddress.findUnique({ where: { id: aid } });
    if (!a) throw new NotFoundException('Address not found');
    await this.customer(a.customerId, me);
    return this.prisma.$transaction(async (tx) => {
      if (b.isDefault) await tx.customerAddress.updateMany({ where: { customerId: a.customerId, isDefault: true, id: { not: aid } }, data: { isDefault: false } });
      return this.addr(await tx.customerAddress.update({ where: { id: aid }, data: { ...b, ...(b.isActive === false ? { isDefault: false } : {}) } }));
    });
  }

  // ───────── Lost customers ─────────
  /** Customers with no order for N days (or never): the ones to call first. Sales executives see their own customers. */
  @Get('lapsed')
  @Require('customers', 'view')
  async lapsed(@Query('days') daysRaw: string | undefined, @CurrentUser() me: Principal) {
    const days = z.coerce.number().int().min(1).max(730).catch(30).parse(daysRaw ?? 30);
    const where: Prisma.CustomerWhereInput = { ...this.scope(me), isActive: true, ...(me.role === 'Sales Executive' ? { assignedExecutiveId: me.employeeId ?? NONE } : {}) };
    const custs = await this.prisma.customer.findMany({ where, include: { assignedExecutive: { select: { name: true } } } });
    const last = await this.prisma.order.groupBy({ by: ['customerId'], where: { customerId: { in: custs.map((c) => c.id) }, status: { notIn: ['DRAFT', 'CANCELLED', 'REJECTED'] } }, _max: { orderDate: true } });
    const by = new Map(last.map((l) => [l.customerId, l._max.orderDate]));
    const now = new Date(`${today()}T00:00:00Z`).getTime();
    return custs.map((c) => { const o = by.get(c.id) ?? null; return { id: c.id, code: `C${String(c.number).padStart(6, '0')}`, businessName: c.businessName, mobile: c.mobile, territory: c.territory ?? '', executive: c.assignedExecutive?.name ?? '', lastOrder: d(o), daysSince: o ? Math.round((now - o.getTime()) / 86_400_000) : null }; })
      .filter((r) => r.daysSince === null || r.daysSince >= days)
      .sort((a, c) => (c.daysSince ?? 99999) - (a.daysSince ?? 99999));
  }

  // ───────── Tasks ─────────
  private async taskRows(where: Prisma.TaskWhereInput, orgId: string) {
    const rows = await this.prisma.task.findMany({ where: { organizationId: orgId, ...where }, orderBy: [{ status: 'desc' }, { dueDate: 'asc' }], take: 300 });
    const emps = new Map((await this.prisma.employee.findMany({ where: { id: { in: rows.map((r) => r.assignedTo) } }, select: { id: true, name: true } })).map((e) => [e.id, e.name]));
    const cs = new Map((await this.prisma.customer.findMany({ where: { id: { in: rows.flatMap((r) => (r.customerId ? [r.customerId] : [])) } }, select: { id: true, businessName: true } })).map((c) => [c.id, c.businessName]));
    const t = today();
    return rows.map((r) => ({ id: r.id, title: r.title, customer: r.customerId ? cs.get(r.customerId) ?? '' : '', assignedTo: emps.get(r.assignedTo) ?? '', due: d(r.dueDate), notes: r.notes ?? '', status: r.status === 'DONE' ? 'Done' : d(r.dueDate) < t ? 'Overdue' : d(r.dueDate) === t ? 'Due today' : 'Open' }));
  }

  @Get('tasks')
  @Require('visits', 'view')
  async tasks(@Query('scope') scope: string | undefined, @CurrentUser() me: Principal) {
    if (scope === 'all') {
      if (!me.isOwner && !me.permissions.includes('team.create')) throw new ForbiddenException('Only team leads can see everyone’s tasks');
      return this.taskRows({ status: 'OPEN' }, me.organizationId);
    }
    return this.taskRows({ assignedTo: me.employeeId, status: 'OPEN' }, me.organizationId);
  }

  @Post('tasks')
  @Require('visits', 'create')
  async addTask(@Body(new ZodPipe(taskBody)) b: z.infer<typeof taskBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    const to = b.assignedTo ?? me.employeeId;
    if (to !== me.employeeId && !me.isOwner && !me.permissions.includes('team.create')) throw new ForbiddenException('You can only create tasks for yourself');
    if (!(await this.prisma.employee.findFirst({ where: { id: to, organizationId: me.organizationId, status: { not: 'LEFT' } } }))) throw new BadRequestException('assignedTo: employee not found');
    if (b.customerId) await this.customer(b.customerId, me);
    const t = await this.prisma.task.create({ data: { organizationId: me.organizationId, customerId: b.customerId ?? null, assignedTo: to, title: b.title, notes: b.notes ?? null, dueDate: new Date(b.dueDate), createdBy: me.userId } });
    await audit(this.prisma, { userId: me.userId, action: 'TASK_CREATED', entity: 'task', entityId: t.id, newValue: { title: b.title, due: b.dueDate, assignedTo: to }, ip: req.ip });
    return { id: t.id };
  }

  @Post('tasks/:id/done')
  @Require('visits', 'view')
  async done(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    const t = await this.prisma.task.findFirst({ where: { id, organizationId: me.organizationId } });
    if (!t) throw new NotFoundException('Task not found');
    if (t.assignedTo !== me.employeeId && !me.isOwner && !me.permissions.includes('team.create')) throw new ForbiddenException('This task belongs to someone else');
    if (t.status === 'DONE') throw new BadRequestException('Already done');
    await this.prisma.task.update({ where: { id }, data: { status: 'DONE', doneAt: new Date() } });
    return { id, status: 'DONE', at: fmtDate(new Date()) };
  }
}
