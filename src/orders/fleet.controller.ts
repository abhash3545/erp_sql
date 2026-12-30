import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { fmtDate } from '../common/dates';
import { mobile } from '../common/schemas';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { dispatchNo, dispatchScope } from './dispatch.controller';
import { orderNo } from './orders.controller';
import { dateOrBlank as d } from '../common/util';

const MAX_POD = 1024 * 1024;
const opt = <T extends z.ZodType>(s: T) => z.union([z.literal('').transform(() => null), s]).nullable().optional();
const vehicleBody = z.strictObject({ number: z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z0-9 -]{4,20}$/, 'is not a valid vehicle number')), kind: opt(z.string().trim().min(1).max(40)), capacityKg: opt(z.coerce.number().int().min(1).max(100_000)), ownerName: opt(z.string().trim().min(1).max(100)), isActive: z.boolean().optional() });
const driverBody = z.strictObject({ name: z.string().trim().min(2).max(100), mobile: opt(mobile), licenceNo: opt(z.string().trim().min(5).max(30)), licenceExpiry: opt(z.iso.date()), isActive: z.boolean().optional() });
const transportBody = z.strictObject({ transportCost: opt(z.coerce.number().min(0).max(10_000_000).multipleOf(0.01)), ewayBillNo: opt(z.string().trim().regex(/^\d{12}$/, 'must be 12 digits')), vehicleId: opt(z.uuid()), driverId: opt(z.uuid()), transporterName: opt(z.string().trim().min(2).max(100)), transporterGstin: opt(z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/, 'is not a valid GSTIN')) });
const podBody = z.strictObject({ deliveredTo: z.string().trim().min(2).max(100), note: opt(z.string().trim().min(1).max(300)), photo: z.string().min(20).max(Math.ceil((MAX_POD * 4) / 3) + 64).optional() });
const imgType = (b: Buffer) => (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'image/jpeg' : b.length > 8 && b.subarray(1, 4).toString('latin1') === 'PNG' ? 'image/png' : b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp' : null);
const licence = (e: Date | null) => { if (!e) return ''; const left = Math.round((e.getTime() - Date.now()) / 86_400_000); return left < 0 ? 'Expired' : left <= 30 ? 'Expires soon' : 'Valid'; };

/** Vehicles, drivers, and the paperwork around a dispatch: transport cost, e-way bill number, delivery challan and proof of delivery. */
@Controller()
export class FleetController {
  constructor(private readonly prisma: PrismaService) {}

  // ───────── Vehicles and drivers ─────────
  @Get('fleet/vehicles')
  @Require('dispatch', 'view')
  async vehicles(@CurrentUser() me: Principal) {
    return (await this.prisma.vehicle.findMany({ where: { organizationId: me.organizationId }, orderBy: { number: 'asc' } })).map((v) => ({ id: v.id, number: v.number, kind: v.kind ?? '', capacityKg: v.capacityKg ?? '', ownerName: v.ownerName ?? '', isActive: v.isActive }));
  }
  @Post('fleet/vehicles')
  @Require('dispatch', 'create')
  async addVehicle(@Body(new ZodPipe(vehicleBody)) b: z.infer<typeof vehicleBody>, @CurrentUser() me: Principal) {
    if (await this.prisma.vehicle.findUnique({ where: { organizationId_number: { organizationId: me.organizationId, number: b.number } } })) throw new BadRequestException('number: this vehicle is already listed');
    return { id: (await this.prisma.vehicle.create({ data: { organizationId: me.organizationId, number: b.number, kind: b.kind ?? null, capacityKg: b.capacityKg ?? null, ownerName: b.ownerName ?? null } })).id };
  }
  @Patch('fleet/vehicles/:id')
  @Require('dispatch', 'edit')
  async editVehicle(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(vehicleBody.partial())) b: Partial<z.infer<typeof vehicleBody>>, @CurrentUser() me: Principal) {
    if (!(await this.prisma.vehicle.findFirst({ where: { id, organizationId: me.organizationId } }))) throw new NotFoundException('Vehicle not found');
    await this.prisma.vehicle.update({ where: { id }, data: b });
    return { id };
  }
  @Get('fleet/drivers')
  @Require('dispatch', 'view')
  async drivers(@CurrentUser() me: Principal) {
    return (await this.prisma.driver.findMany({ where: { organizationId: me.organizationId }, orderBy: { name: 'asc' } })).map((x) => ({ id: x.id, name: x.name, mobile: x.mobile ?? '', licenceNo: x.licenceNo ?? '', licenceExpiry: d(x.licenceExpiry), licence: licence(x.licenceExpiry), isActive: x.isActive }));
  }
  @Post('fleet/drivers')
  @Require('dispatch', 'create')
  async addDriver(@Body(new ZodPipe(driverBody)) b: z.infer<typeof driverBody>, @CurrentUser() me: Principal) {
    return { id: (await this.prisma.driver.create({ data: { organizationId: me.organizationId, name: b.name, mobile: b.mobile ?? null, licenceNo: b.licenceNo ?? null, licenceExpiry: b.licenceExpiry ? new Date(b.licenceExpiry) : null } })).id };
  }
  @Patch('fleet/drivers/:id')
  @Require('dispatch', 'edit')
  async editDriver(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(driverBody.partial())) b: Partial<z.infer<typeof driverBody>>, @CurrentUser() me: Principal) {
    if (!(await this.prisma.driver.findFirst({ where: { id, organizationId: me.organizationId } }))) throw new NotFoundException('Driver not found');
    const { licenceExpiry, ...rest } = b;
    await this.prisma.driver.update({ where: { id }, data: { ...rest, ...(licenceExpiry !== undefined ? { licenceExpiry: licenceExpiry ? new Date(licenceExpiry) : null } : {}) } });
    return { id };
  }

  // ───────── Per-dispatch paperwork ─────────
  private async dispatch(id: string, me: Principal) {
    const x = await this.prisma.dispatch.findFirst({ where: { id, ...dispatchScope(me) }, include: { order: { include: { customer: true } }, location: true, lines: { include: { orderLine: { include: { product: true } } } } } });
    if (!x) throw new NotFoundException('Dispatch not found');
    return x;
  }

  @Patch('dispatches/:id/transport')
  @Require('dispatch', 'edit')
  async transport(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(transportBody)) b: z.infer<typeof transportBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    const x = await this.dispatch(id, me);
    if (b.vehicleId && !(await this.prisma.vehicle.findFirst({ where: { id: b.vehicleId, organizationId: me.organizationId } }))) throw new BadRequestException('vehicleId: unknown vehicle');
    if (b.driverId && !(await this.prisma.driver.findFirst({ where: { id: b.driverId, organizationId: me.organizationId } }))) throw new BadRequestException('driverId: unknown driver');
    await this.prisma.dispatch.update({ where: { id }, data: { ...(b.transportCost !== undefined ? { transportCost: b.transportCost } : {}), ...(b.ewayBillNo !== undefined ? { ewayBillNo: b.ewayBillNo } : {}), ...(b.transporterName !== undefined ? { transporterName: b.transporterName } : {}), ...(b.transporterGstin !== undefined ? { transporterGstin: b.transporterGstin } : {}), ...(b.vehicleId !== undefined ? { vehicleId: b.vehicleId } : {}), ...(b.driverId !== undefined ? { driverId: b.driverId } : {}) } });
    await audit(this.prisma, { userId: me.userId, action: 'DISPATCH_TRANSPORT', entity: 'dispatch', entityId: x.id, newValue: b, ip: req.ip });
    return { id };
  }

  @Put('dispatches/:id/pod')
  @Require('dispatch', 'edit')
  async pod(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(podBody)) b: z.infer<typeof podBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    const x = await this.dispatch(id, me);
    if (x.status === 'DISPATCHED') throw new BadRequestException('Record the delivery first, then add the proof of delivery');
    let photo: { type: string; data: Uint8Array<ArrayBuffer> } | null = null;
    if (b.photo) {
      const raw = b.photo.replace(/^data:[^;]+;base64,/, '');
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new BadRequestException('photo: not a valid picture');
      const buf = Buffer.from(raw, 'base64');
      if (buf.length > MAX_POD) throw new BadRequestException('photo: too large, the limit is 1 MB');
      const type = imgType(buf);
      if (!type) throw new BadRequestException('photo: use a JPEG, PNG or WebP picture');
      photo = { type, data: Uint8Array.from(buf) };
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.dispatch.update({ where: { id }, data: { deliveredTo: b.deliveredTo, podNote: b.note ?? null } });
      if (photo) await tx.dispatchPod.upsert({ where: { dispatchId: id }, create: { dispatchId: id, contentType: photo.type, data: photo.data }, update: { contentType: photo.type, data: photo.data, updatedAt: new Date() } });
      await audit(tx, { userId: me.userId, action: 'DISPATCH_POD', entity: 'dispatch', entityId: id, newValue: { deliveredTo: b.deliveredTo, photo: !!photo }, ip: req.ip });
    });
    return { id };
  }

  @Get('dispatches/:id/pod')
  @Require('dispatch', 'view')
  async podFile(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal, @Res() res: Response) {
    await this.dispatch(id, me);
    const p = await this.prisma.dispatchPod.findUnique({ where: { dispatchId: id } });
    if (!p) throw new NotFoundException('No proof of delivery picture');
    res.set({ 'Content-Type': p.contentType, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Content-Length': String(p.data.length) }).end(Buffer.from(p.data));
  }

  /** Goes with the goods. It never shows a rate or an amount, so the driver and the receiver cannot read prices from it. */
  @Get('dispatches/:id/challan')
  @Require('dispatch', 'view')
  async challan(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal, @Res() res: Response) {
    const x = await this.dispatch(id, me);
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: me.organizationId } });
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const chunks: Buffer[] = []; doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((ok) => doc.on('end', () => ok(Buffer.concat(chunks))));
    doc.font('Helvetica-Bold').fontSize(15).text('DELIVERY CHALLAN', { align: 'center' }).moveDown(0.3).fontSize(11).text(org.name, { align: 'center' }).font('Helvetica').fontSize(9).text(org.address, { align: 'center' });
    doc.moveDown().fontSize(10).text(`Challan no: ${dispatchNo(x.number)}        Date: ${fmtDate(x.dispatchDate)}`).text(`Order: ${orderNo(x.order.number)}        Dispatched from: ${x.location.name}`);
    doc.moveDown(0.5).font('Helvetica-Bold').text('Deliver to').font('Helvetica').text(x.order.customer.businessName).text(`${x.order.customer.address}, ${x.order.customer.district}`);
    doc.moveDown(0.5).text(`Vehicle: ${x.vehicleNo}        Driver: ${x.driverName}${x.driverMobile ? ' (' + x.driverMobile + ')' : ''}`);
    if (x.ewayBillNo) doc.text(`E-way bill no: ${x.ewayBillNo}`);
    doc.moveDown();
    const cols = [40, 70, 330, 400, 480];
    let y = doc.y; doc.font('Helvetica-Bold');
    ['No.', 'Product', 'Bags', 'Weight (kg)'].forEach((h, k) => doc.text(h, cols[k], y, { width: cols[k + 1] - cols[k] - 4 }));
    doc.font('Helvetica'); y += 18;
    let bags = 0, kg = 0;
    x.lines.forEach((l, i) => {
      const w = (l.bags * l.orderLine.product.weightPerBagG) / 1000; bags += l.bags; kg += w;
      [String(i + 1), `${l.orderLine.product.name} (${l.orderLine.product.sku})`, String(l.bags), w.toLocaleString('en-IN')].forEach((t, k) => doc.text(t, cols[k], y, { width: cols[k + 1] - cols[k] - 4 })); y += 16;
    });
    doc.font('Helvetica-Bold'); doc.text('Total', cols[1], y + 4); doc.text(String(bags), cols[2], y + 4); doc.text(kg.toLocaleString('en-IN'), cols[3], y + 4);
    doc.font('Helvetica').fontSize(9); doc.x = 40; doc.y = y + 50;
    doc.text('Received the above goods in good condition.').moveDown(3).text('Receiver name and signature: ______________________________        Date: ____________');
    doc.moveDown(2).fontSize(8).text('This challan shows quantities only. Prices are on the tax invoice.');
    doc.end();
    const buf = await done;
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${dispatchNo(x.number)}-challan.pdf"`, 'Content-Length': String(buf.length) }).end(buf);
  }

  /** Transport cost per trip and per bag, for the month or range. */
  @Get('fleet/trip-costs')
  @Require('dispatch', 'view')
  async tripCosts(@CurrentUser() me: Principal) {
    const rows = await this.prisma.dispatch.findMany({ where: { ...dispatchScope(me), transportCost: { not: null } }, include: { lines: true, order: { include: { customer: { select: { businessName: true } } } } }, orderBy: { dispatchDate: 'desc' }, take: 500 });
    return rows.map((x) => { const bags = x.lines.reduce((s, l) => s + l.bags, 0); const cost = Number(x.transportCost); return { id: x.id, dispatch: dispatchNo(x.number), date: fmtDate(x.dispatchDate), customer: x.order.customer.businessName, vehicleNo: x.vehicleNo, bags, cost, perBag: bags ? Math.round((cost / bags) * 100) / 100 : 0 }; });
  }
}
