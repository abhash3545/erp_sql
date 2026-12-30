import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { OrderStatus, Prisma } from '@prisma/client';
import type { Request } from 'express';
import { z } from 'zod';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { assertNotFuture, fmtDate, isoDate, toDate } from '../common/dates';
import { json } from '../common/json';
import { ZodPipe } from '../common/zod.pipe';
import { mobile } from '../common/schemas';
import { PrismaService } from '../prisma/prisma.service';
import { StockService } from '../stock/stock.service';
import { InvoiceService } from '../invoices/invoice.service';
import { orderNo } from './orders.controller';

const NO_LOCATION = '00000000-0000-0000-0000-000000000000';
export const dispatchNo = (n: number) => `DSP-${String(n).padStart(5, '0')}`;

const createBody = z.strictObject({
  orderId: z.uuid(), dispatchDate: isoDate, vehicleNo: z.string().trim().toUpperCase().min(4).max(20),
  driverName: z.string().trim().min(2).max(100), driverMobile: mobile.optional(), note: z.string().trim().max(500).optional(),
  lrNo: z.string().trim().max(40).optional(),
  ewayBillNo: z.string().trim().regex(/^\d{12}$/, 'must be the 12 digits from the e-way bill portal').optional(),
  transporterName: z.string().trim().min(2).max(100).optional(), transporterGstin: z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/, 'is not a valid GSTIN').optional(),
  lines: z.array(z.strictObject({ orderLineId: z.uuid(), bags: z.coerce.number().int().min(1).max(100_000) })).min(1).max(50),
});
const deliverBody = z.strictObject({
  deliveredAt: isoDate, note: z.string().trim().max(500).optional(),
  lines: z.array(z.strictObject({ lineId: z.uuid(), deliveredBags: z.coerce.number().int().min(0).max(100_000) })).min(1).max(50),
});

export { syncOrderStatus } from './order-status';
import { syncOrderStatus } from './order-status';

/** Who may see which dispatches: everyone in the organisation, narrowed for outlet managers and sales executives. */
export function dispatchScope(me: Principal): Prisma.DispatchWhereInput {
  const base: Prisma.DispatchWhereInput = { order: { customer: { organizationId: me.organizationId } } };
  if (me.role === 'Outlet Manager') return { ...base, locationId: me.locationId ?? NO_LOCATION };
  if (me.role === 'Sales Executive') return { ...base, order: { customer: { organizationId: me.organizationId }, OR: [{ createdById: me.userId }, { customer: { assignedExecutiveId: me.employeeId ?? NO_LOCATION } }] } };
  return base;
}

@Controller('dispatches')
export class DispatchController {
  constructor(private readonly prisma: PrismaService, private readonly stock: StockService, private readonly invoices: InvoiceService) {}

  private scope(me: Principal): Prisma.DispatchWhereInput { return dispatchScope(me); }

  @Get()
  @Require('dispatch', 'view')
  async list(@CurrentUser() me: Principal) {
    const rows = await this.prisma.dispatch.findMany({
      where: this.scope(me), orderBy: { number: 'desc' }, take: 500,
      include: { order: { select: { number: true, customer: { select: { businessName: true } } } }, location: { select: { name: true } }, lines: true, invoices: { where: { status: 'ISSUED' }, select: { id: true, number: true } } },
    });
    return rows.map((d) => ({
      id: d.id, number: dispatchNo(d.number), order: orderNo(d.order.number), customer: d.order.customer.businessName, date: fmtDate(d.dispatchDate), from: d.location.name,
      vehicleNo: d.vehicleNo, driver: d.driverName, bags: d.lines.reduce((s, l) => s + l.bags, 0), status: d.status, invoice: d.invoices[0]?.number ?? null, invoiceId: d.invoices[0]?.id ?? null,
    }));
  }

  @Get(':id')
  @Require('dispatch', 'view')
  async one(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    const d = await this.prisma.dispatch.findFirst({ where: { id, ...this.scope(me) }, include: { lines: { include: { orderLine: { include: { product: { select: { sku: true, name: true } } } } } }, order: { select: { number: true } } } });
    if (!d) throw new NotFoundException('Dispatch not found');
    return { id: d.id, number: dispatchNo(d.number), order: orderNo(d.order.number), status: d.status, vehicleNo: d.vehicleNo, driverName: d.driverName, driverMobile: d.driverMobile, date: fmtDate(d.dispatchDate),
      lines: d.lines.map((l) => ({ id: l.id, sku: l.orderLine.product.sku, product: l.orderLine.product.name, bags: l.bags, deliveredBags: l.deliveredBags })) };
  }

  @Post()
  @Require('dispatch', 'create')
  async create(@Body(new ZodPipe(createBody)) b: z.infer<typeof createBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    assertNotFuture(b.dispatchDate);
    const res = await this.prisma.$transaction(async (tx) => {
      // Two people dispatching the same order queue here instead of deadlocking on its lines.
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${b.orderId} FOR UPDATE`;
      const o = await tx.order.findFirst({ where: { id: b.orderId, customer: { organizationId: me.organizationId } }, include: { lines: true } });
      if (!o) throw new NotFoundException('Order not found');
      if (me.role === 'Outlet Manager' && o.locationId !== me.locationId) throw new ForbiddenException('This order is dispatched from another location');
      if (!['ASSIGNED', 'PARTIALLY_DISPATCHED'].includes(o.status)) throw new BadRequestException('Only an order assigned to a warehouse, or partly dispatched, can be dispatched');
      if (new Set(b.lines.map((l) => l.orderLineId)).size !== b.lines.length) throw new BadRequestException('A line appears twice');
      const d = await tx.dispatch.create({ data: { orderId: o.id, locationId: o.locationId, dispatchDate: toDate(b.dispatchDate), vehicleNo: b.vehicleNo, driverName: b.driverName, driverMobile: b.driverMobile ?? null, note: b.note ?? null, ewayBillNo: b.ewayBillNo ?? null, lrNo: b.lrNo || null, transporterName: b.transporterName ?? null, transporterGstin: b.transporterGstin ?? null, createdById: me.userId } });
      for (const l of b.lines) {
        const line = o.lines.find((x) => x.id === l.orderLineId);
        if (!line) throw new BadRequestException('A line does not belong to this order');
        // The WHERE clause is the guard: two people dispatching the last bags cannot both succeed.
        const n = await tx.$executeRaw`UPDATE order_lines SET dispatched_bags = dispatched_bags + ${l.bags} WHERE id = ${line.id} AND dispatched_bags + ${l.bags} <= bags`;
        if (n === 0) throw new BadRequestException(`More than the remaining quantity was dispatched (ordered ${line.bags}, already out ${line.dispatchedBags})`);
        await tx.dispatchLine.create({ data: { dispatchId: d.id, orderLineId: line.id, bags: l.bags } });
        await this.stock.post(tx, { locationId: o.locationId, productId: line.productId, bags: -l.bags, type: 'DISPATCH', postingDate: d.dispatchDate, refType: 'DISPATCH', refId: d.id, userId: me.userId });
      }
      const status = await syncOrderStatus(tx, o.id);
      await tx.orderEvent.create({ data: { orderId: o.id, userId: me.userId, action: 'DISPATCHED', fromStatus: o.status, toStatus: status, note: `${dispatchNo(d.number)} ${b.vehicleNo}` } });
      await audit(tx, { userId: me.userId, action: 'DISPATCH_CREATE', entity: 'dispatch', entityId: d.id, newValue: json({ number: d.number, lines: b.lines }), ip: req.ip });
      return { id: d.id, number: dispatchNo(d.number), orderStatus: status };
    });
    // Automatic invoicing is an owner setting, off by default. A failure here never undoes the dispatch: the goods have left.
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: me.organizationId }, select: { autoInvoice: true } });
    if (!org.autoInvoice) return res;
    try {
      const invoice = await this.invoices.issue(me, { dispatchId: res.id, invoiceDate: b.dispatchDate }, req.ip, true);
      return { ...res, invoice };
    } catch (e) {
      return { ...res, invoiceError: e instanceof Error ? e.message : 'The invoice could not be created. Create it from the dispatch.' };
    }
  }

  /** Records what the customer actually received. Bags not delivered go back to stock and back onto the order. */
  @Post(':id/deliver')
  @Require('dispatch', 'edit')
  deliver(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(deliverBody)) b: z.infer<typeof deliverBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    assertNotFuture(b.deliveredAt);
    return this.prisma.$transaction(async (tx) => {
      const d = await tx.dispatch.findFirst({ where: { id, ...this.scope(me) }, include: { lines: { include: { orderLine: true } }, invoices: { where: { status: 'ISSUED' } } } });
      if (!d) throw new NotFoundException('Dispatch not found');
      if (d.status !== 'DISPATCHED') throw new BadRequestException('Delivery has already been recorded');
      if (d.invoices.length) throw new BadRequestException('This dispatch is already invoiced. Cancel the invoice first, or raise a credit note.');
      if (b.lines.length !== d.lines.length || new Set(b.lines.map((l) => l.lineId)).size !== d.lines.length) throw new BadRequestException('Give the delivered quantity for every line');
      let short = 0;
      for (const l of b.lines) {
        const line = d.lines.find((x) => x.id === l.lineId);
        if (!line) throw new BadRequestException('A line does not belong to this dispatch');
        if (l.deliveredBags > line.bags) throw new BadRequestException('Delivered more than was dispatched');
        await tx.dispatchLine.update({ where: { id: line.id }, data: { deliveredBags: l.deliveredBags } });
        const missing = line.bags - l.deliveredBags;
        if (missing > 0) {
          short += missing;
          await tx.$executeRaw`UPDATE order_lines SET dispatched_bags = dispatched_bags - ${missing} WHERE id = ${line.orderLineId}`;
          await this.stock.post(tx, { locationId: d.locationId, productId: line.orderLine.productId, bags: missing, type: 'SALES_RETURN', postingDate: toDate(b.deliveredAt), refType: 'DISPATCH_SHORT', refId: d.id, userId: me.userId, note: 'Short delivery returned' });
        }
      }
      if (short > 0 && !b.note) throw new BadRequestException('note: please explain the short delivery');
      await tx.dispatch.update({ where: { id }, data: { status: short ? 'SHORT_DELIVERED' : 'DELIVERED', deliveredAt: toDate(b.deliveredAt), note: b.note ?? d.note } });
      const status = await syncOrderStatus(tx, d.orderId);
      await tx.orderEvent.create({ data: { orderId: d.orderId, userId: me.userId, action: short ? 'SHORT_DELIVERY' : 'DELIVERED', fromStatus: null, toStatus: status, note: short ? `${short} bags short. ${b.note}` : null } });
      await audit(tx, { userId: me.userId, action: 'DISPATCH_DELIVER', entity: 'dispatch', entityId: id, newValue: json({ lines: b.lines, short }), ip: req.ip });
      return { status: short ? 'SHORT_DELIVERED' : 'DELIVERED', shortBags: short };
    });
  }
}
