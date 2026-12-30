import { nextCode } from '../common/codes';
import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { toDate, today, fmtDate as d } from '../common/dates';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { r3 } from '../common/util';

const kg = z.coerce.number().gt(0).max(100_000_000).refine((v) => Math.round(v * 1000) / 1000 === v, 'at most 3 decimals');
const rate = z.coerce.number().gt(0).max(1_000_000).refine((v) => Math.round(v * 1000) / 1000 === v, 'at most 3 decimals');
const materialBody = z.strictObject({ code: z.union([z.string().trim().min(1).max(20).regex(/^[A-Za-z0-9._-]+$/, 'letters, digits . _ - only').transform((s) => s.toUpperCase()), z.literal('')]).optional(), name: z.string().trim().min(2).max(100), reorderKg: z.coerce.number().min(0).max(100_000_000).default(0) });
const materialPatch = z.strictObject({ name: z.string().trim().min(2).max(100).optional(), reorderKg: z.coerce.number().min(0).max(100_000_000).optional(), isActive: z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]).optional() });
const poBody = z.strictObject({
  supplierId: z.uuid(), orderDate: z.iso.date(), expectedDate: z.iso.date().optional(), note: z.string().trim().max(300).optional(),
  lines: z.array(z.strictObject({ materialId: z.uuid(), qtyKg: kg, ratePerKg: rate })).min(1).max(30),
});
const grnBody = z.strictObject({
  purchaseOrderId: z.uuid().optional(), supplierId: z.uuid().optional(), locationId: z.uuid(), receiptDate: z.iso.date(), vehicleNo: z.string().trim().max(20).optional(), note: z.string().trim().max(300).optional(),
  lines: z.array(z.strictObject({ materialId: z.uuid(), receivedKg: kg, deductionKg: z.coerce.number().min(0).max(100_000_000).default(0), ratePerKg: rate.optional(), moisturePct: z.coerce.number().min(0).max(100).optional(), note: z.string().trim().max(200).optional() })).min(1).max(30),
});
const issueBody = z.strictObject({ materialId: z.uuid(), locationId: z.uuid(), qtyKg: kg, date: z.iso.date(), note: z.string().trim().max(300).optional() });
const adjustBody = z.strictObject({ materialId: z.uuid(), locationId: z.uuid(), qtyKg: z.coerce.number().min(-100_000_000).max(100_000_000).refine((v) => v !== 0 && Math.round(v * 1000) / 1000 === v, 'give a non-zero quantity with at most 3 decimals'), date: z.iso.date(), reason: z.string().trim().min(3).max(300) });
type Tx = Parameters<Parameters<PrismaService['$transaction']>[0]>[0];

/** Raw materials in kilograms: purchase orders, goods received notes, issue to production, stock and supplier rate comparison. Stock is tracked in kg; the money side stays in the purchase bills. */
@Controller()
export class MaterialsController {
  constructor(private readonly prisma: PrismaService) {}

  private async next(tx: Tx, seq: 'purchase_order_seq' | 'goods_receipt_seq', prefix: string) {
    await tx.$executeRaw`UPDATE app_sequences SET value = LAST_INSERT_ID(value + 1) WHERE name = ${seq}`;
    const r = await tx.$queryRaw<{ n: bigint }[]>`SELECT LAST_INSERT_ID() AS n`;
    return `${prefix}-${String(r[0]!.n).padStart(5, '0')}`;
  }
  private async stockOf(tx: Tx, materialId: string, locationId: string) {
    await tx.$queryRaw`SELECT id FROM raw_materials WHERE id = ${materialId} FOR UPDATE`; // serialises stock changes per material
    const a = await tx.rawMaterialMovement.aggregate({ where: { materialId, locationId }, _sum: { qtyKg: true } });
    return Number(a._sum.qtyKg ?? 0);
  }
  private async material(id: string, me: Principal, db: Tx | PrismaService = this.prisma) {
    const m = await db.rawMaterial.findFirst({ where: { id, organizationId: me.organizationId } });
    if (!m) throw new BadRequestException('materialId: unknown raw material');
    return m;
  }
  private async place(id: string) { if (!(await this.prisma.location.findFirst({ where: { id } }))) throw new BadRequestException('locationId: unknown location'); }

  // ───────── Materials ─────────
  @Get('materials')
  @Require('purchases', 'view')
  async list(@CurrentUser() me: Principal) {
    const ms = await this.prisma.rawMaterial.findMany({ where: { organizationId: me.organizationId }, orderBy: { code: 'asc' } });
    const st = await this.prisma.rawMaterialMovement.groupBy({ by: ['materialId'], where: { organizationId: me.organizationId }, _sum: { qtyKg: true } });
    const m = new Map(st.map((s) => [s.materialId, Number(s._sum.qtyKg ?? 0)]));
    return ms.map((x) => { const stock = r3(m.get(x.id) ?? 0); return { id: x.id, code: x.code, name: x.name, stockKg: stock, reorderKg: Number(x.reorderKg), low: Number(x.reorderKg) > 0 && stock <= Number(x.reorderKg) ? 'Reorder' : '', active: x.isActive ? 'Yes' : 'No' }; });
  }

  @Post('materials')
  @Require('purchases', 'create')
  async create(@Body(new ZodPipe(materialBody)) b: z.infer<typeof materialBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    const code = b.code || await this.prisma.$transaction((tx) => nextCode(tx, 'material', me.organizationId));
    if (await this.prisma.rawMaterial.findUnique({ where: { organizationId_code: { organizationId: me.organizationId, code } } })) throw new BadRequestException('code: this code is already used');
    const m = await this.prisma.rawMaterial.create({ data: { organizationId: me.organizationId, ...b, code } });
    await audit(this.prisma, { userId: me.userId, action: 'RAW_MATERIAL_CREATED', entity: 'raw_material', entityId: m.id, newValue: b, ip: req.ip });
    return { id: m.id };
  }

  @Patch('materials/:id')
  @Require('purchases', 'edit')
  async patch(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(materialPatch)) b: z.infer<typeof materialPatch>, @CurrentUser() me: Principal, @Req() req: Request) {
    await this.material(id, me);
    await this.prisma.rawMaterial.update({ where: { id }, data: b });
    await audit(this.prisma, { userId: me.userId, action: 'RAW_MATERIAL_UPDATED', entity: 'raw_material', entityId: id, newValue: b, ip: req.ip });
    return { ok: true };
  }

  // ───────── Purchase orders ─────────
  @Get('purchase-orders')
  @Require('purchases', 'view')
  async pos(@CurrentUser() me: Principal) {
    const rows = await this.prisma.purchaseOrder.findMany({ where: { organizationId: me.organizationId }, orderBy: { createdAt: 'desc' }, take: 300, include: { lines: { include: { material: { select: { code: true, name: true } } } }, receipts: { include: { lines: true } } } });
    const sup = new Map((await this.prisma.supplier.findMany({ where: { id: { in: rows.map((r) => r.supplierId) } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
    return rows.map((p) => {
      const got = new Map<string, number>(); for (const g of p.receipts) for (const l of g.lines) got.set(l.materialId, (got.get(l.materialId) ?? 0) + Number(l.netKg));
      const ordered = p.lines.reduce((s, l) => s + Number(l.qtyKg), 0); const recd = p.lines.reduce((s, l) => s + (got.get(l.materialId) ?? 0), 0);
      return { id: p.id, number: p.number, date: d(p.orderDate), expected: p.expectedDate ? d(p.expectedDate) : '', supplier: sup.get(p.supplierId) ?? '', items: p.lines.map((l) => `${l.material.name} ${Number(l.qtyKg)} kg @ ${Number(l.ratePerKg)}`).join(', '), orderedKg: r3(ordered), receivedKg: r3(recd), pendingKg: r3(Math.max(0, ordered - recd)), value: r3(p.lines.reduce((s, l) => s + Number(l.qtyKg) * Number(l.ratePerKg), 0)), status: p.status, note: p.note ?? '' };
    });
  }

  @Post('purchase-orders')
  @Require('purchases', 'create')
  async createPo(@Body(new ZodPipe(poBody)) b: z.infer<typeof poBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (!(await this.prisma.supplier.findFirst({ where: { id: b.supplierId, organizationId: me.organizationId } }))) throw new BadRequestException('supplierId: unknown supplier');
    if (b.expectedDate && b.expectedDate < b.orderDate) throw new BadRequestException('expectedDate: cannot be before the order date');
    if (new Set(b.lines.map((l) => l.materialId)).size !== b.lines.length) throw new BadRequestException('lines: each material can appear once');
    for (const l of b.lines) await this.material(l.materialId, me);
    return this.prisma.$transaction(async (tx) => {
      const number = await this.next(tx, 'purchase_order_seq', 'PO');
      const p = await tx.purchaseOrder.create({ data: { organizationId: me.organizationId, number, supplierId: b.supplierId, orderDate: toDate(b.orderDate), expectedDate: b.expectedDate ? toDate(b.expectedDate) : null, note: b.note, createdBy: me.userId, lines: { create: b.lines } } });
      await audit(tx, { userId: me.userId, action: 'PURCHASE_ORDER_CREATED', entity: 'purchase_order', entityId: p.id, newValue: b, ip: req.ip });
      return { id: p.id, number };
    });
  }

  @Post('purchase-orders/:id/close')
  @Require('purchases', 'edit')
  async closePo(@Param('id', ParseUUIDPipe) id: string, @Body() body: { cancel?: boolean }, @CurrentUser() me: Principal, @Req() req: Request) {
    const p = await this.prisma.purchaseOrder.findFirst({ where: { id, organizationId: me.organizationId }, include: { receipts: true } });
    if (!p) throw new NotFoundException('Purchase order not found');
    if (['CLOSED', 'CANCELLED', 'RECEIVED'].includes(p.status)) throw new BadRequestException(`This order is already ${p.status.toLowerCase()}`);
    const cancel = body?.cancel === true && p.receipts.length === 0;
    await this.prisma.purchaseOrder.update({ where: { id }, data: { status: cancel ? 'CANCELLED' : 'CLOSED' } });
    await audit(this.prisma, { userId: me.userId, action: cancel ? 'PURCHASE_ORDER_CANCELLED' : 'PURCHASE_ORDER_CLOSED', entity: 'purchase_order', entityId: id, ip: req.ip });
    return { status: cancel ? 'CANCELLED' : 'CLOSED' };
  }

  // ───────── Goods received ─────────
  @Get('goods-receipts')
  @Require('purchases', 'view')
  async grns(@CurrentUser() me: Principal) {
    const rows = await this.prisma.goodsReceipt.findMany({ where: { organizationId: me.organizationId }, orderBy: { createdAt: 'desc' }, take: 300, include: { purchaseOrder: { select: { number: true } }, purchaseBill: { select: { number: true, supplierInvoiceNo: true } }, lines: { include: { material: { select: { name: true } } } } } });
    const sup = new Map((await this.prisma.supplier.findMany({ where: { id: { in: rows.map((r) => r.supplierId) } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
    const loc = new Map((await this.prisma.location.findMany({ select: { id: true, name: true } })).map((l) => [l.id, l.name]));
    return rows.map((g) => ({ id: g.id, number: g.number, date: d(g.receiptDate), po: g.purchaseOrder?.number ?? '', supplier: sup.get(g.supplierId) ?? '', location: loc.get(g.locationId) ?? '', vehicle: g.vehicleNo ?? '', billed: g.purchaseBill ? `Bill ${g.purchaseBill.number} (${g.purchaseBill.supplierInvoiceNo})` : 'Not billed',
      items: g.lines.map((l) => `${l.material.name}: ${Number(l.receivedKg)} kg${Number(l.deductionKg) ? ` less ${Number(l.deductionKg)} = ${Number(l.netKg)} kg` : ''} @ ${Number(l.ratePerKg)}`).join('; '), netKg: r3(g.lines.reduce((s, l) => s + Number(l.netKg), 0)) }));
  }

  /** Receipts from a supplier that no purchase bill covers yet, for the bill form. */
  @Get('goods-receipts/unbilled')
  @Require('purchases', 'view')
  async unbilled(@Query(new ZodPipe(z.object({ supplierId: z.uuid() }))) q: { supplierId: string }, @CurrentUser() me: Principal) {
    const rows = await this.prisma.goodsReceipt.findMany({ where: { organizationId: me.organizationId, supplierId: q.supplierId, purchaseBillId: null }, orderBy: { receiptDate: 'asc' }, include: { lines: { include: { material: { select: { name: true } } } } } });
    return rows.map((g) => ({ id: g.id, number: g.number, date: d(g.receiptDate), netKg: r3(g.lines.reduce((s, l) => s + Number(l.netKg), 0)), value: Math.round(g.lines.reduce((s, l) => s + Number(l.netKg) * Number(l.ratePerKg), 0) * 100) / 100, items: g.lines.map((l) => `${l.material.name} ${Number(l.netKg)} kg`).join(', ') }));
  }

  @Post('goods-receipts')
  @Require('purchases', 'create')
  async receive(@Body(new ZodPipe(grnBody)) b: z.infer<typeof grnBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (b.receiptDate > today()) throw new BadRequestException('receiptDate: cannot be in the future');
    await this.place(b.locationId);
    if (new Set(b.lines.map((l) => l.materialId)).size !== b.lines.length) throw new BadRequestException('lines: each material can appear once');
    return this.prisma.$transaction(async (tx) => {
      const po = b.purchaseOrderId ? await tx.purchaseOrder.findFirst({ where: { id: b.purchaseOrderId, organizationId: me.organizationId }, include: { lines: true, receipts: { include: { lines: true } } } }) : null;
      if (b.purchaseOrderId && !po) throw new BadRequestException('purchaseOrderId: unknown purchase order');
      if (po && ['CLOSED', 'CANCELLED', 'RECEIVED'].includes(po.status)) throw new BadRequestException(`purchaseOrderId: this order is ${po.status.toLowerCase()}`);
      const supplierId = po?.supplierId ?? b.supplierId;
      if (!supplierId) throw new BadRequestException('supplierId: choose the supplier (or a purchase order)');
      if (b.supplierId && po && b.supplierId !== po.supplierId) throw new BadRequestException('supplierId: does not match the purchase order');
      if (!(await tx.supplier.findFirst({ where: { id: supplierId, organizationId: me.organizationId } }))) throw new BadRequestException('supplierId: unknown supplier');
      const got = new Map<string, number>(); for (const g of po?.receipts ?? []) for (const l of g.lines) got.set(l.materialId, (got.get(l.materialId) ?? 0) + Number(l.netKg));
      const lines = [];
      for (const [i, l] of b.lines.entries()) {
        await this.material(l.materialId, me, tx);
        if (l.deductionKg >= l.receivedKg) throw new BadRequestException(`Line ${i + 1}: the deduction must be less than the weight received`);
        const pl = po?.lines.find((x) => x.materialId === l.materialId);
        if (po && !pl) throw new BadRequestException(`Line ${i + 1}: this material is not on the purchase order`);
        const net = r3(l.receivedKg - l.deductionKg);
        if (pl && (got.get(l.materialId) ?? 0) + net > Number(pl.qtyKg) * 1.1) throw new BadRequestException(`Line ${i + 1}: this would receive more than 110% of the ordered ${Number(pl.qtyKg)} kg`);
        const ratePerKg = l.ratePerKg ?? (pl ? Number(pl.ratePerKg) : undefined);
        if (!ratePerKg) throw new BadRequestException(`Line ${i + 1}: give the rate per kg`);
        lines.push({ materialId: l.materialId, receivedKg: l.receivedKg, deductionKg: l.deductionKg, netKg: net, ratePerKg, moisturePct: l.moisturePct, note: l.note });
      }
      const number = await this.next(tx, 'goods_receipt_seq', 'GRN');
      const g = await tx.goodsReceipt.create({ data: { organizationId: me.organizationId, number, purchaseOrderId: po?.id, supplierId, locationId: b.locationId, receiptDate: toDate(b.receiptDate), vehicleNo: b.vehicleNo, note: b.note, createdBy: me.userId, lines: { create: lines } } });
      for (const l of lines) await tx.rawMaterialMovement.create({ data: { organizationId: me.organizationId, materialId: l.materialId, locationId: b.locationId, kind: 'RECEIPT', qtyKg: l.netKg, ratePerKg: l.ratePerKg, movementDate: toDate(b.receiptDate), refType: 'GRN', refId: g.id, createdBy: me.userId } });
      if (po) {
        for (const l of lines) got.set(l.materialId, (got.get(l.materialId) ?? 0) + l.netKg);
        const full = po.lines.every((x) => (got.get(x.materialId) ?? 0) >= Number(x.qtyKg));
        await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: full ? 'RECEIVED' : 'PARTIAL' } });
      }
      await audit(tx, { userId: me.userId, action: 'GOODS_RECEIVED', entity: 'goods_receipt', entityId: g.id, newValue: b, ip: req.ip });
      return { id: g.id, number };
    });
  }

  // ───────── Issue to production, adjustments, stock ─────────
  @Post('materials/issue')
  @Require('purchases', 'create')
  async issue(@Body(new ZodPipe(issueBody)) b: z.infer<typeof issueBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (b.date > today()) throw new BadRequestException('date: cannot be in the future');
    await this.place(b.locationId); await this.material(b.materialId, me);
    return this.prisma.$transaction(async (tx) => {
      const have = await this.stockOf(tx, b.materialId, b.locationId);
      if (b.qtyKg > have + 1e-9) throw new BadRequestException(`qtyKg: only ${r3(have)} kg is in stock here`);
      const m = await tx.rawMaterialMovement.create({ data: { organizationId: me.organizationId, materialId: b.materialId, locationId: b.locationId, kind: 'ISSUE', qtyKg: -b.qtyKg, movementDate: toDate(b.date), refType: 'PRODUCTION', note: b.note, createdBy: me.userId } });
      await audit(tx, { userId: me.userId, action: 'MATERIAL_ISSUED', entity: 'raw_material_movement', entityId: m.id, newValue: b, ip: req.ip });
      return { id: m.id, balanceKg: r3(have - b.qtyKg) };
    });
  }

  @Post('materials/adjust')
  @Require('purchases', 'approve')
  async adjust(@Body(new ZodPipe(adjustBody)) b: z.infer<typeof adjustBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    if (b.date > today()) throw new BadRequestException('date: cannot be in the future');
    await this.place(b.locationId); await this.material(b.materialId, me);
    return this.prisma.$transaction(async (tx) => {
      const have = await this.stockOf(tx, b.materialId, b.locationId);
      if (have + b.qtyKg < -1e-9) throw new BadRequestException(`qtyKg: that would make stock negative (${r3(have)} kg now)`);
      const m = await tx.rawMaterialMovement.create({ data: { organizationId: me.organizationId, materialId: b.materialId, locationId: b.locationId, kind: 'ADJUSTMENT', qtyKg: b.qtyKg, movementDate: toDate(b.date), refType: 'ADJUSTMENT', note: b.reason, createdBy: me.userId } });
      await audit(tx, { userId: me.userId, action: 'MATERIAL_ADJUSTED', entity: 'raw_material_movement', entityId: m.id, newValue: b, ip: req.ip });
      return { id: m.id, balanceKg: r3(have + b.qtyKg) };
    });
  }

  @Get('materials/stock')
  @Require('purchases', 'view')
  async stock(@CurrentUser() me: Principal) {
    const mv = await this.prisma.rawMaterialMovement.findMany({ where: { organizationId: me.organizationId }, select: { materialId: true, locationId: true, kind: true, qtyKg: true, ratePerKg: true } });
    const ms = new Map((await this.prisma.rawMaterial.findMany({ where: { organizationId: me.organizationId } })).map((m) => [m.id, m]));
    const loc = new Map((await this.prisma.location.findMany({ select: { id: true, name: true } })).map((l) => [l.id, l.name]));
    const g = new Map<string, { m: string; l: string; kg: number; inKg: number; inVal: number }>();
    for (const x of mv) { const k = x.materialId + x.locationId; const r = g.get(k) ?? { m: x.materialId, l: x.locationId, kg: 0, inKg: 0, inVal: 0 }; r.kg += Number(x.qtyKg); if (x.kind === 'RECEIPT') { r.inKg += Number(x.qtyKg); r.inVal += Number(x.qtyKg) * Number(x.ratePerKg ?? 0); } g.set(k, r); }
    return [...g.values()].filter((r) => ms.has(r.m)).map((r) => { const m = ms.get(r.m)!; const avg = r.inKg ? r.inVal / r.inKg : 0; return { id: r.m + r.l, material: `${m.code} ${m.name}`, location: loc.get(r.l) ?? '', stockKg: r3(r.kg), avgRatePerKg: Math.round(avg * 1000) / 1000, value: Math.round(r.kg * avg * 100) / 100, reorderKg: Number(m.reorderKg), low: Number(m.reorderKg) > 0 && r.kg <= Number(m.reorderKg) ? 'Reorder' : '' }; }).sort((a, b) => a.material.localeCompare(b.material));
  }

  @Get('materials/movements')
  @Require('purchases', 'view')
  async movements(@Query(new ZodPipe(z.object({ materialId: z.uuid().optional() }))) q: { materialId?: string }, @CurrentUser() me: Principal) {
    const rows = await this.prisma.rawMaterialMovement.findMany({ where: { organizationId: me.organizationId, ...(q.materialId ? { materialId: q.materialId } : {}) }, orderBy: [{ movementDate: 'desc' }, { createdAt: 'desc' }], take: 500, include: { material: { select: { code: true, name: true } } } });
    const loc = new Map((await this.prisma.location.findMany({ select: { id: true, name: true } })).map((l) => [l.id, l.name]));
    return rows.map((r) => ({ id: r.id, date: d(r.movementDate), material: `${r.material.code} ${r.material.name}`, location: loc.get(r.locationId) ?? '', kind: r.kind, qtyKg: Number(r.qtyKg), rate: r.ratePerKg == null ? null : Number(r.ratePerKg), note: r.note ?? r.refType ?? '' }));
  }

  // ───────── Supplier rate comparison ─────────
  @Get('materials/rates')
  @Require('purchases', 'view')
  async rates(@Query(new ZodPipe(z.object({ view: z.enum(['summary', 'monthly']).default('summary'), materialId: z.uuid().optional() }))) q: { view: 'summary' | 'monthly'; materialId?: string }, @CurrentUser() me: Principal) {
    const ls = await this.prisma.goodsReceiptLine.findMany({ where: { goodsReceipt: { organizationId: me.organizationId }, ...(q.materialId ? { materialId: q.materialId } : {}) }, select: { materialId: true, netKg: true, ratePerKg: true, material: { select: { code: true, name: true } }, goodsReceipt: { select: { supplierId: true, receiptDate: true } } }, orderBy: { goodsReceipt: { receiptDate: 'asc' } } });
    const sup = new Map((await this.prisma.supplier.findMany({ where: { organizationId: me.organizationId }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
    const g = new Map<string, { material: string; supplier: string; month: string; last: number; lastDate: string; min: number; max: number; kg: number; val: number; n: number }>();
    for (const l of ls) {
      const month = d(l.goodsReceipt.receiptDate).slice(0, 7); const rt = Number(l.ratePerKg);
      const k = `${l.materialId}|${l.goodsReceipt.supplierId}|${q.view === 'monthly' ? month : ''}`;
      const r = g.get(k) ?? { material: `${l.material.code} ${l.material.name}`, supplier: sup.get(l.goodsReceipt.supplierId) ?? '', month, last: rt, lastDate: '', min: rt, max: rt, kg: 0, val: 0, n: 0 };
      r.last = rt; r.lastDate = d(l.goodsReceipt.receiptDate); r.min = Math.min(r.min, rt); r.max = Math.max(r.max, rt); r.kg += Number(l.netKg); r.val += Number(l.netKg) * rt; r.n++; g.set(k, r);
    }
    return [...g.entries()].map(([k, r]) => ({ id: k, material: r.material, supplier: r.supplier, ...(q.view === 'monthly' ? { month: r.month } : { lastRate: r.last, lastDate: r.lastDate }), avgRate: r.kg ? Math.round((r.val / r.kg) * 1000) / 1000 : 0, minRate: r.min, maxRate: r.max, totalKg: r3(r.kg), receipts: r.n }))
      .sort((a, b) => a.material.localeCompare(b.material) || (q.view === 'monthly' ? String((b as { month?: string }).month).localeCompare(String((a as { month?: string }).month)) : a.avgRate - b.avgRate));
  }
}
