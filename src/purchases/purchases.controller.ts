import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { z } from 'zod';
import { JournalService, type Line } from '../accounting/journal.service';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { assertNotFuture, fmtDate, isoDate, today, toDate } from '../common/dates';
import { assertGstinMatchesState, json } from '../common/json';
import { email, gstin, required, stateCode } from '../common/schemas';
import { ZodPipe } from '../common/zod.pipe';
import { lineTax, setOff, sumTax, toPaise, toRupees } from '../invoices/gst';
import { PrismaService } from '../prisma/prisma.service';
import { StockService } from '../stock/stock.service';
import { r2 } from '../common/util';

const supplierCode = (n: number) => `S${String(n).padStart(6, '0')}`;
const optional = (max: number) => z.string().trim().max(max).nullable().optional();
const gstRate = z.coerce.number().min(0).max(40).refine((v) => Math.round(v * 100) % 25 === 0, 'must be a valid GST rate such as 0, 5, 18');
const pan = z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'is not a valid PAN format'));

const supplierFields = {
  name: required(200), contactPerson: optional(200), mobile: z.string().trim().regex(/^[0-9+\s-]{7,15}$/, 'is not a valid phone number').nullable().optional(),
  email: email.nullable().optional(), address: required(500), stateCode, gstin: gstin.nullable().optional(), pan: pan.nullable().optional(),
  paymentDays: z.coerce.number().int().min(0).max(365).optional(),
};
const supplierCreate = z.strictObject(supplierFields);
const supplierUpdate = z.strictObject({ ...supplierFields, isActive: z.boolean() }).partial();
const rangeQ = z.object({ from: isoDate.optional(), to: isoDate.optional() });

const paymentBody = z.strictObject({
  supplierId: z.uuid(), date: isoDate, amount: z.coerce.number().positive().max(1_000_000_000).multipleOf(0.01),
  mode: z.enum(['Cash', 'Bank transfer', 'UPI', 'Cheque']), cashBankId: z.uuid(), reference: z.string().trim().max(100).optional(),
});

const billLine = z.strictObject({
  kind: z.enum(['PRODUCT', 'ACCOUNT']), productId: z.uuid().optional(), accountId: z.uuid().optional(),
  description: z.string().trim().max(300).optional(), hsnCode: z.string().trim().regex(/^\d{4,8}$/, 'HSN must be 4 to 8 digits').optional(),
  qty: z.coerce.number().positive().max(100_000_000), unit: z.string().trim().max(10).optional(),
  rate: z.coerce.number().min(0).max(1_000_000_000), gstRate, itcEligible: z.boolean().optional(),
});
const billBody = z.strictObject({
  supplierId: z.uuid(), supplierInvoiceNo: required(50), supplierInvoiceDate: isoDate, billDate: isoDate, dueDate: isoDate.optional(),
  locationId: z.uuid(), narration: z.string().trim().max(1000).optional(), lines: z.array(billLine).min(1).max(60),
  goodsReceiptIds: z.array(z.uuid()).max(30).optional(),
});
const cancelBody = z.strictObject({ reason: z.string().trim().min(5).max(500) });
const returnBody = z.strictObject({
  billId: z.uuid(), returnDate: isoDate, reason: z.string().trim().min(5).max(500),
  lines: z.array(z.strictObject({ billLineId: z.uuid(), qty: z.coerce.number().positive().max(100_000_000) })).min(1).max(60),
});

/** Accounts that a purchase line may be booked to: expenses and fixed assets, never the system cost accounts. */
const BLOCKED_KEYS = ['COGS', 'PRODUCTION', 'PURCHASE_RETURNS', 'ROUND_OFF'];
const allowedAccount = (a: { systemKey: string | null; group: { type: string; code: string } }) =>
  !BLOCKED_KEYS.includes(a.systemKey ?? '') && (a.group.type === 'EXPENSE' || a.group.code === '1500' || a.systemKey === 'RAW_STOCK');

@Controller('suppliers')
export class SuppliersController {
  constructor(private readonly prisma: PrismaService, private readonly books: JournalService) {}

  private view(s: Prisma.SupplierGetPayload<object>, owed = 0) {
    const { organizationId: _o, number, ...rest } = s;
    return { ...rest, code: supplierCode(number), outstanding: owed };
  }

  @Get()
  @Require('purchases', 'view')
  async list(@CurrentUser() me: Principal) {
    const rows = await this.prisma.supplier.findMany({ where: { organizationId: me.organizationId }, orderBy: { number: 'asc' } });
    const out = await this.books.payables(this.prisma, toDate(today()), rows.map((r) => r.id));
    return rows.map((r) => this.view(r, out.get(r.id)?.balance ?? 0));
  }

  @Get('ageing')
  @Require('purchases', 'view')
  async ageing(@CurrentUser() me: Principal) {
    const rows = await this.prisma.supplier.findMany({ where: { organizationId: me.organizationId }, orderBy: { name: 'asc' } });
    const out = await this.books.payables(this.prisma, toDate(today()), rows.map((r) => r.id));
    return rows.map((s) => ({ id: s.id, supplier: s.name, ...(out.get(s.id) ?? { balance: 0, overdue: 0, current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90p: 0, advance: 0 }) }))
      .filter((r) => r.balance !== 0).sort((a, b) => b.balance - a.balance);
  }

  @Get('payments')
  @Require('payments', 'view')
  async payments(@CurrentUser() me: Principal) {
    const rows = await this.prisma.journalLine.findMany({
      where: { supplierId: { not: null }, debit: { gt: 0 }, entry: { type: 'PAYMENT', financialYear: { organizationId: me.organizationId } } },
      include: { entry: true, supplier: { select: { name: true } } }, orderBy: [{ entry: { entryDate: 'desc' } }, { entry: { number: 'desc' } }], take: 500,
    });
    return rows.map((l) => ({ id: l.id, number: l.entry.number, date: fmtDate(l.entry.entryDate), supplier: l.supplier!.name, mode: l.memo ?? '', narration: l.entry.narration, amount: Number(l.debit) }));
  }

  @Post('payments')
  @Require('payments', 'create')
  pay(@Body(new ZodPipe(paymentBody)) b: z.infer<typeof paymentBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    assertNotFuture(b.date);
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.supplier.findFirst({ where: { id: b.supplierId, organizationId: me.organizationId } });
      if (!s) throw new BadRequestException('supplierId: not found');
      const cb = await tx.account.findFirst({ where: { id: b.cashBankId, OR: [{ isCash: true }, { isBank: true }] } });
      if (!cb) throw new BadRequestException('cashBankId: must be a cash or bank account');
      if ((b.mode === 'Cash') !== cb.isCash) throw new BadRequestException(b.mode === 'Cash' ? 'Cash must come from a cash account' : 'Choose a bank account for this mode');
      const e = await this.books.post(tx, {
        type: 'PAYMENT', date: toDate(b.date), narration: `Payment to ${s.name} (${b.mode}${b.reference ? ' ' + b.reference : ''})`, userId: me.userId, refType: 'VOUCHER',
        lines: [{ accountId: await this.books.accountId(tx, 'PAYABLE'), supplierId: s.id, debit: b.amount, memo: b.mode }, { accountId: cb.id, credit: b.amount }],
      });
      if (b.mode === 'Cheque') await tx.cheque.create({ data: { organizationId: me.organizationId, direction: 'ISSUED', chequeNo: (b.reference ?? 'NA').slice(0, 20), chequeDate: toDate(b.date), amount: b.amount, supplierId: s.id, journalEntryId: e.id, createdBy: me.userId } });
      await audit(tx, { userId: me.userId, action: 'SUPPLIER_PAYMENT', entity: 'journal_entry', entityId: e.id, newValue: json({ number: e.number, amount: b.amount, supplier: s.id }), ip: req.ip });
      return { id: e.id, number: e.number };
    });
  }

  @Post()
  @Require('purchases', 'create')
  async create(@Body(new ZodPipe(supplierCreate)) b: z.infer<typeof supplierCreate>, @CurrentUser() me: Principal, @Req() req: Request) {
    assertGstinMatchesState(b.gstin, b.stateCode);
    if (b.gstin && b.pan && b.gstin.slice(2, 12) !== b.pan) throw new BadRequestException('pan: does not match the GSTIN');
    if (b.gstin && await this.prisma.supplier.findFirst({ where: { organizationId: me.organizationId, gstin: b.gstin } })) throw new ConflictException('A supplier with this GSTIN already exists');
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.supplier.create({ data: { ...b, organizationId: me.organizationId } });
      await audit(tx, { userId: me.userId, action: 'SUPPLIER_CREATED', entity: 'supplier', entityId: s.id, newValue: json(this.view(s)), ip: req.ip });
      return this.view(s);
    });
  }

  @Patch(':id')
  @Require('purchases', 'edit')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(supplierUpdate)) b: z.infer<typeof supplierUpdate>, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.supplier.findFirst({ where: { id, organizationId: me.organizationId } });
      if (!found) throw new NotFoundException('Supplier not found');
      const g = b.gstin === undefined ? found.gstin : b.gstin; const st = b.stateCode ?? found.stateCode;
      assertGstinMatchesState(g, st);
      const after = await tx.supplier.update({ where: { id }, data: b });
      await audit(tx, { userId: me.userId, action: 'SUPPLIER_UPDATED', entity: 'supplier', entityId: id, oldValue: json(this.view(found)), newValue: json(this.view(after)), ip: req.ip });
      return this.view(after);
    });
  }

  /** What we owe one supplier, entry by entry. */
  @Get(':id/statement')
  @Require('purchases', 'view')
  async statement(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(rangeQ)) q: z.infer<typeof rangeQ>, @CurrentUser() me: Principal) {
    const s = await this.prisma.supplier.findFirst({ where: { id, organizationId: me.organizationId } });
    if (!s) throw new NotFoundException('Supplier not found');
    const from = toDate(q.from ?? `${today().slice(0, 4)}-04-01`), to = toDate(q.to ?? today());
    const lines = await this.prisma.journalLine.findMany({
      where: { supplierId: id, account: { systemKey: 'PAYABLE' }, entry: { entryDate: { lte: to } } },
      select: { debit: true, credit: true, memo: true, entry: { select: { entryDate: true, number: true, type: true, narration: true } } },
      orderBy: [{ entry: { entryDate: 'asc' } }, { id: 'asc' }],
    });
    let bal = 0; const rows: { date: string; voucher: string; type: string; narration: string; debit: number; credit: number; balance: number }[] = [];
    let opening = 0;
    for (const l of lines) {
      const delta = toPaise(Number(l.credit)) - toPaise(Number(l.debit)); bal += delta;
      if (l.entry.entryDate < from) { opening = bal; continue; }
      rows.push({ date: fmtDate(l.entry.entryDate), voucher: l.entry.number, type: l.entry.type, narration: l.entry.narration, debit: Number(l.debit), credit: Number(l.credit), balance: bal / 100 });
    }
    return { supplier: { id: s.id, code: supplierCode(s.number), name: s.name, gstin: s.gstin }, from: fmtDate(from), to: fmtDate(to), opening: opening / 100, rows, closing: bal / 100 };
  }
}

type LineCalc = {
  input: z.infer<typeof billLine>; description: string; hsn: string; unit: string; itc: boolean;
  t: { taxable: number; cgst: number; sgst: number; igst: number }; product?: { id: string; name: string }; accountId?: string;
};

@Controller('purchases')
export class PurchasesController {
  constructor(private readonly prisma: PrismaService, private readonly books: JournalService, private readonly stock: StockService) {}

  /** Everything the bill form needs in one call, so the Purchase Manager needs no other module's permissions. */
  @Get('lookups')
  @Require('purchases', 'view')
  async lookups(@CurrentUser() me: Principal) {
    const [suppliers, products, locations, accounts] = await Promise.all([
      this.prisma.supplier.findMany({ where: { organizationId: me.organizationId, isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, gstin: true, stateCode: true, paymentDays: true } }),
      this.prisma.product.findMany({ where: { isActive: true }, orderBy: { sku: 'asc' }, select: { id: true, sku: true, name: true, hsnCode: true, gstRate: true } }),
      this.prisma.location.findMany({ where: { organizationId: me.organizationId, isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, stateCode: true } }),
      this.prisma.account.findMany({ where: { isActive: true }, include: { group: true }, orderBy: { code: 'asc' } }),
    ]);
    return {
      suppliers, products: products.map((p) => ({ ...p, gstRate: Number(p.gstRate) })), locations,
      accounts: accounts.filter(allowedAccount).map((a) => ({ id: a.id, label: `${a.code} ${a.name}`, isDefault: a.systemKey === 'PURCHASES' })),
    };
  }

  private async vouchers(ids: string[]) {
    const es = await this.prisma.journalEntry.findMany({ where: { id: { in: ids } }, select: { id: true, number: true } });
    return new Map(es.map((e) => [e.id, e.number]));
  }

  @Get('bills')
  @Require('purchases', 'view')
  async bills(@CurrentUser() me: Principal) {
    const rows = await this.prisma.purchaseBill.findMany({ where: { supplier: { organizationId: me.organizationId } }, orderBy: [{ billDate: 'desc' }, { number: 'desc' }], take: 500, include: { location: { select: { name: true } } } });
    const v = await this.vouchers(rows.map((r) => r.journalEntryId));
    return rows.map((b) => ({ id: b.id, voucher: v.get(b.journalEntryId), date: fmtDate(b.billDate), supplier: b.supplierName, invoiceNo: b.supplierInvoiceNo, invoiceDate: fmtDate(b.supplierInvoiceDate), location: b.location.name, taxable: Number(b.taxable), tax: r2(Number(b.cgst) + Number(b.sgst) + Number(b.igst)), total: Number(b.total), dueDate: fmtDate(b.dueDate), status: b.status }));
  }

  @Get('bills/:id')
  @Require('purchases', 'view')
  async bill(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    const b = await this.prisma.purchaseBill.findFirst({ where: { id, supplier: { organizationId: me.organizationId } }, include: { lines: { orderBy: { id: 'asc' }, include: { returnLines: true } }, returns: true, location: { select: { name: true } } } });
    if (!b) throw new NotFoundException('Purchase bill not found');
    const v = await this.vouchers([b.journalEntryId, ...b.returns.map((r) => r.journalEntryId)]);
    return {
      id: b.id, voucher: v.get(b.journalEntryId), supplier: { id: b.supplierId, name: b.supplierName, gstin: b.supplierGstin, stateCode: b.supplierStateCode }, supplierInvoiceNo: b.supplierInvoiceNo,
      supplierInvoiceDate: fmtDate(b.supplierInvoiceDate), billDate: fmtDate(b.billDate), dueDate: fmtDate(b.dueDate), location: b.location.name, placeOfSupply: b.placeOfSupply, intraState: b.supplierStateCode === b.placeOfSupply,
      status: b.status, narration: b.narration, cancelReason: b.cancelReason,
      taxable: Number(b.taxable), cgst: Number(b.cgst), sgst: Number(b.sgst), igst: Number(b.igst), roundOff: Number(b.roundOff), total: Number(b.total),
      lines: b.lines.map((l) => ({ id: l.id, kind: l.kind, description: l.description, hsn: l.hsnCode, qty: Number(l.qty), unit: l.unit, rate: Number(l.rate), gstRate: Number(l.gstRate), itcEligible: l.itcEligible, taxable: Number(l.taxable), cgst: Number(l.cgst), sgst: Number(l.sgst), igst: Number(l.igst), returned: Number(l.returnLines.reduce((s, x) => s + Number(x.qty), 0)) })),
      returns: b.returns.map((r) => ({ voucher: v.get(r.journalEntryId), date: fmtDate(r.returnDate), reason: r.reason, total: Number(r.total) })),
    };
  }

  @Post('bills')
  @Require('purchases', 'create')
  create(@Body(new ZodPipe(billBody)) b: z.infer<typeof billBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    assertNotFuture(b.billDate);
    if (b.supplierInvoiceDate > b.billDate) throw new BadRequestException('supplierInvoiceDate: cannot be after the bill date');
    return this.prisma.$transaction(async (tx) => {
      const sup = await tx.supplier.findFirst({ where: { id: b.supplierId, organizationId: me.organizationId, isActive: true } });
      if (!sup) throw new BadRequestException('supplierId: not found or inactive');
      const loc = await tx.location.findFirst({ where: { id: b.locationId, organizationId: me.organizationId, isActive: true } });
      if (!loc) throw new BadRequestException('locationId: not found');
      const dup = await tx.purchaseBill.findFirst({ where: { supplierId: sup.id, status: 'POSTED', supplierInvoiceNo: { equals: b.supplierInvoiceNo } } });
      if (dup) throw new ConflictException(`This supplier invoice is already booked (${b.supplierInvoiceNo})`);
      const intra = sup.stateCode === loc.stateCode;
      const registered = !!sup.gstin;

      const calc: LineCalc[] = [];
      for (const l of b.lines) {
        let description = l.description ?? ''; let hsn = l.hsnCode ?? ''; let unit = l.unit ?? ''; let product: LineCalc['product']; let accountId: string | undefined;
        if (l.kind === 'PRODUCT') {
          if (!l.productId) throw new BadRequestException('Choose a product on every product line');
          if (!Number.isInteger(l.qty)) throw new BadRequestException('Product quantity must be whole bags');
          const p = await tx.product.findFirst({ where: { id: l.productId, isActive: true } });
          if (!p) throw new BadRequestException('Product not found');
          product = { id: p.id, name: p.name }; description = description || p.name; hsn = hsn || p.hsnCode; unit = 'BAG';
        } else {
          if (!l.accountId) throw new BadRequestException('Choose an account on every other line');
          const a = await tx.account.findFirst({ where: { id: l.accountId, isActive: true }, include: { group: true } });
          if (!a || !allowedAccount(a)) throw new BadRequestException('That account cannot be used on a purchase bill');
          if (!description) throw new BadRequestException('Describe what was bought on every line');
          accountId = a.id; unit = unit || 'NOS';
        }
        if (!registered && l.gstRate > 0) throw new BadRequestException('This supplier has no GSTIN, so GST cannot be charged on the bill. (Reverse charge is not supported in this version.)');
        if (l.gstRate > 0 && !hsn) throw new BadRequestException(`Enter the HSN code for "${description}"`);
        const taxable = Math.round(l.qty * toPaise(l.rate));
        calc.push({ input: l, description, hsn, unit, itc: registered && l.gstRate > 0 && l.itcEligible !== false, t: lineTax(1, taxable, l.gstRate, intra), product, accountId });
      }
      const sum = sumTax(calc.map((c) => c.t));
      if (sum.total <= 0) throw new BadRequestException('The bill total must be more than zero');

      // Debits: each line at taxable value (plus the tax we cannot claim back), and claimable tax to the input-credit accounts.
      const debit = new Map<string, number>(); let itcC = 0, itcS = 0, itcI = 0;
      const inventory = await this.books.accountId(tx, 'INVENTORY'); const defaultPurchases = await this.books.accountId(tx, 'PURCHASES');
      const lineCost: number[] = [];
      for (const c of calc) {
        const tax = c.t.cgst + c.t.sgst + c.t.igst;
        const cost = c.t.taxable + (c.itc ? 0 : tax); lineCost.push(cost);
        const acc = c.product ? inventory : (c.accountId ?? defaultPurchases);
        debit.set(acc, (debit.get(acc) ?? 0) + cost);
        if (c.itc) { itcC += c.t.cgst; itcS += c.t.sgst; itcI += c.t.igst; }
      }
      const lines: Line[] = [...debit].map(([accountId, p]) => ({ accountId, debit: toRupees(p) }));
      if (itcC) lines.push({ accountId: await this.books.accountId(tx, 'CGST_IN'), debit: toRupees(itcC) });
      if (itcS) lines.push({ accountId: await this.books.accountId(tx, 'SGST_IN'), debit: toRupees(itcS) });
      if (itcI) lines.push({ accountId: await this.books.accountId(tx, 'IGST_IN'), debit: toRupees(itcI) });
      if (sum.roundOff) lines.push({ accountId: await this.books.accountId(tx, 'ROUND_OFF'), ...(sum.roundOff > 0 ? { debit: toRupees(sum.roundOff) } : { credit: toRupees(-sum.roundOff) }) });
      const dueDate = toDate(b.dueDate ?? addDays(b.billDate, sup.paymentDays));
      lines.push({ accountId: await this.books.accountId(tx, 'PAYABLE'), supplierId: sup.id, credit: toRupees(sum.total), dueDate, memo: b.supplierInvoiceNo });

      const billId = randomUUID();
      const je = await this.books.post(tx, { type: 'PURCHASE_BILL', date: toDate(b.billDate), narration: `Purchase from ${sup.name}, invoice ${b.supplierInvoiceNo}`, userId: me.userId, locationId: loc.id, refType: 'PURCHASE_BILL', refId: billId, lines });
      await tx.purchaseBill.create({ data: {
        id: billId, supplierId: sup.id, supplierName: sup.name, supplierGstin: sup.gstin, supplierStateCode: sup.stateCode, supplierInvoiceNo: b.supplierInvoiceNo, supplierInvoiceDate: toDate(b.supplierInvoiceDate),
        billDate: toDate(b.billDate), dueDate, locationId: loc.id, placeOfSupply: loc.stateCode, taxable: toRupees(sum.taxable), cgst: toRupees(sum.cgst), sgst: toRupees(sum.sgst), igst: toRupees(sum.igst),
        roundOff: toRupees(sum.roundOff), total: toRupees(sum.total), narration: b.narration ?? null, journalEntryId: je.id, createdById: me.userId,
        lines: { create: calc.map((c) => ({
          kind: c.input.kind, productId: c.product?.id ?? null, accountId: c.accountId ?? null, description: c.description, hsnCode: c.hsn, qty: c.input.qty, unit: c.unit, rate: c.input.rate, gstRate: c.input.gstRate,
          itcEligible: c.itc, taxable: toRupees(c.t.taxable), cgst: toRupees(c.t.cgst), sgst: toRupees(c.t.sgst), igst: toRupees(c.t.igst) })) },
      } });
      for (const [i, c] of calc.entries()) {
        if (!c.product) continue;
        await this.stock.post(tx, { locationId: loc.id, productId: c.product.id, bags: c.input.qty, type: 'PURCHASE', postingDate: toDate(b.billDate), refType: 'PURCHASE_BILL', refId: billId, userId: me.userId,
          unitCost: r2(lineCost[i] / 100 / c.input.qty), note: `${sup.name} ${b.supplierInvoiceNo}` });
      }
      if (b.goodsReceiptIds?.length) {
        const ids = [...new Set(b.goodsReceiptIds)];
        const ok = await tx.goodsReceipt.updateMany({ where: { id: { in: ids }, organizationId: me.organizationId, supplierId: sup.id, purchaseBillId: null }, data: { purchaseBillId: billId } });
        if (ok.count !== ids.length) throw new BadRequestException('goodsReceiptIds: each receipt must be from this supplier and not already billed');
      }
      await audit(tx, { userId: me.userId, action: 'PURCHASE_BILL_POSTED', entity: 'purchase_bill', entityId: billId, newValue: json({ voucher: je.number, supplier: sup.name, invoice: b.supplierInvoiceNo, total: toRupees(sum.total) }), ip: req.ip });
      return { id: billId, voucher: je.number, total: toRupees(sum.total) };
    });
  }

  @Post('bills/:id/cancel')
  @Require('purchases', 'approve')
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(cancelBody)) b: z.infer<typeof cancelBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const bill = await tx.purchaseBill.findFirst({ where: { id, supplier: { organizationId: me.organizationId } }, include: { lines: true, returns: true } });
      if (!bill) throw new NotFoundException('Purchase bill not found');
      if (bill.status === 'CANCELLED') throw new BadRequestException('Already cancelled');
      if (bill.returns.length) throw new BadRequestException('A debit note exists against this bill. Cancelling is not possible.');
      const je = await tx.journalEntry.findUniqueOrThrow({ where: { id: bill.journalEntryId }, include: { lines: true } });
      await this.books.post(tx, { type: 'REVERSAL', date: toDate(today()), narration: `Cancellation of purchase bill ${je.number}: ${b.reason}`, userId: me.userId, locationId: bill.locationId, refType: 'PURCHASE_BILL', refId: bill.id, reversalOfId: je.id,
        lines: je.lines.map((l) => ({ accountId: l.accountId, customerId: l.customerId, supplierId: l.supplierId, debit: Number(l.credit), credit: Number(l.debit) })) });
      for (const l of bill.lines) if (l.productId) {
        await this.stock.post(tx, { locationId: bill.locationId, productId: l.productId, bags: -Number(l.qty), type: 'PURCHASE_RETURN', postingDate: toDate(today()), refType: 'PURCHASE_BILL', refId: bill.id, userId: me.userId, note: `Cancelled: ${b.reason}` });
      }
      await tx.goodsReceipt.updateMany({ where: { purchaseBillId: id }, data: { purchaseBillId: null } });
      await tx.purchaseBill.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: b.reason, cancelledAt: new Date() } });
      await audit(tx, { userId: me.userId, action: 'PURCHASE_BILL_CANCEL', entity: 'purchase_bill', entityId: id, newValue: json({ reason: b.reason }), ip: req.ip });
      return { status: 'CANCELLED' };
    });
  }

  @Get('returns')
  @Require('purchases', 'view')
  async returns(@CurrentUser() me: Principal) {
    const rows = await this.prisma.purchaseReturn.findMany({ where: { bill: { supplier: { organizationId: me.organizationId } } }, include: { bill: { select: { supplierName: true, supplierInvoiceNo: true } } }, orderBy: { createdAt: 'desc' }, take: 500 });
    const v = await this.vouchers(rows.map((r) => r.journalEntryId));
    return rows.map((r) => ({ id: r.id, voucher: v.get(r.journalEntryId), date: fmtDate(r.returnDate), supplier: r.bill.supplierName, invoiceNo: r.bill.supplierInvoiceNo, reason: r.reason, taxable: Number(r.taxable), tax: r2(Number(r.cgst) + Number(r.sgst) + Number(r.igst)), total: Number(r.total) }));
  }

  /** Debit note: part or all of a bill goes back to the supplier. Tax and credit are reversed in proportion. */
  @Post('returns')
  @Require('purchases', 'approve')
  createReturn(@Body(new ZodPipe(returnBody)) b: z.infer<typeof returnBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    assertNotFuture(b.returnDate);
    return this.prisma.$transaction(async (tx) => {
      const bill = await tx.purchaseBill.findFirst({ where: { id: b.billId, supplier: { organizationId: me.organizationId } }, include: { lines: { include: { returnLines: true } } } });
      if (!bill) throw new NotFoundException('Purchase bill not found');
      if (bill.status !== 'POSTED') throw new BadRequestException('This bill is cancelled');
      if (b.returnDate < fmtDate(bill.billDate)) throw new BadRequestException('returnDate: cannot be before the bill date');
      if (new Set(b.lines.map((l) => l.billLineId)).size !== b.lines.length) throw new BadRequestException('A line appears twice');
      const calc = b.lines.map((r) => {
        const l = bill.lines.find((x) => x.id === r.billLineId);
        if (!l) throw new BadRequestException('A line does not belong to this bill');
        if (l.kind === 'PRODUCT' && !Number.isInteger(r.qty)) throw new BadRequestException('Product quantity must be whole bags');
        const done = l.returnLines.reduce((s, x) => s + Number(x.qty), 0); const left = Number(l.qty) - done;
        if (r.qty > left + 1e-9) throw new BadRequestException(`Cannot return more than was bought (${Number(l.qty)}, already returned ${done})`);
        const part = (whole: Prisma.Decimal, prev: (x: Prisma.PurchaseReturnLineGetPayload<object>) => Prisma.Decimal) => {
          const w = toPaise(Number(whole)); const used = l.returnLines.reduce((s, x) => s + toPaise(Number(prev(x))), 0);
          return Math.abs(r.qty - left) < 1e-9 ? w - used : Math.round((w * r.qty) / Number(l.qty));
        };
        return { l, qty: r.qty, t: { taxable: part(l.taxable, (x) => x.taxable), cgst: part(l.cgst, (x) => x.cgst), sgst: part(l.sgst, (x) => x.sgst), igst: part(l.igst, (x) => x.igst) } };
      });
      const sum = sumTax(calc.map((c) => c.t));
      const credit = new Map<string, number>(); let itcC = 0, itcS = 0, itcI = 0;
      const inventory = await this.books.accountId(tx, 'INVENTORY');
      for (const c of calc) {
        const tax = c.t.cgst + c.t.sgst + c.t.igst;
        const acc = c.l.productId ? inventory : c.l.accountId!;
        credit.set(acc, (credit.get(acc) ?? 0) + c.t.taxable + (c.l.itcEligible ? 0 : tax));
        if (c.l.itcEligible) { itcC += c.t.cgst; itcS += c.t.sgst; itcI += c.t.igst; }
      }
      const lines: Line[] = [{ accountId: await this.books.accountId(tx, 'PAYABLE'), supplierId: bill.supplierId, debit: toRupees(sum.total), memo: `Debit note ${bill.supplierInvoiceNo}` }];
      for (const [accountId, p] of credit) lines.push({ accountId, credit: toRupees(p) });
      if (itcC) lines.push({ accountId: await this.books.accountId(tx, 'CGST_IN'), credit: toRupees(itcC) });
      if (itcS) lines.push({ accountId: await this.books.accountId(tx, 'SGST_IN'), credit: toRupees(itcS) });
      if (itcI) lines.push({ accountId: await this.books.accountId(tx, 'IGST_IN'), credit: toRupees(itcI) });
      if (sum.roundOff) lines.push({ accountId: await this.books.accountId(tx, 'ROUND_OFF'), ...(sum.roundOff > 0 ? { credit: toRupees(sum.roundOff) } : { debit: toRupees(-sum.roundOff) }) });
      const retId = randomUUID();
      const je = await this.books.post(tx, { type: 'DEBIT_NOTE', date: toDate(b.returnDate), narration: `Debit note to ${bill.supplierName}, invoice ${bill.supplierInvoiceNo}: ${b.reason}`, userId: me.userId, locationId: bill.locationId, refType: 'PURCHASE_RETURN', refId: retId, lines });
      await tx.purchaseReturn.create({ data: {
        id: retId, billId: bill.id, returnDate: toDate(b.returnDate), reason: b.reason, taxable: toRupees(sum.taxable), cgst: toRupees(sum.cgst), sgst: toRupees(sum.sgst), igst: toRupees(sum.igst),
        roundOff: toRupees(sum.roundOff), total: toRupees(sum.total), journalEntryId: je.id, createdById: me.userId,
        lines: { create: calc.map((c) => ({ billLineId: c.l.id, qty: c.qty, taxable: toRupees(c.t.taxable), cgst: toRupees(c.t.cgst), sgst: toRupees(c.t.sgst), igst: toRupees(c.t.igst) })) },
      } });
      for (const c of calc) if (c.l.productId) {
        await this.stock.post(tx, { locationId: bill.locationId, productId: c.l.productId, bags: -c.qty, type: 'PURCHASE_RETURN', postingDate: toDate(b.returnDate), refType: 'PURCHASE_RETURN', refId: retId, userId: me.userId, note: b.reason });
      }
      await audit(tx, { userId: me.userId, action: 'PURCHASE_RETURN', entity: 'purchase_return', entityId: retId, newValue: json({ voucher: je.number, total: toRupees(sum.total) }), ip: req.ip });
      return { id: retId, voucher: je.number, total: toRupees(sum.total) };
    });
  }

  private range(q: z.infer<typeof rangeQ>) {
    return { from: toDate(q.from ?? `${today().slice(0, 8)}01`), to: toDate(q.to ?? today()) };
  }

  /** Bills and debit notes in date order, with the supplier's GSTIN: what your CA needs for the purchase register. */
  @Get('reports/register')
  @Require('purchases', 'view')
  async register(@Query(new ZodPipe(rangeQ)) q: z.infer<typeof rangeQ>, @CurrentUser() me: Principal) {
    const { from, to } = this.range(q);
    const org = { supplier: { organizationId: me.organizationId } };
    const bills = await this.prisma.purchaseBill.findMany({ where: { ...org, status: 'POSTED', billDate: { gte: from, lte: to } }, orderBy: [{ billDate: 'asc' }, { number: 'asc' }] });
    const notes = await this.prisma.purchaseReturn.findMany({ where: { bill: { ...org, status: 'POSTED' }, returnDate: { gte: from, lte: to } }, include: { bill: true }, orderBy: { returnDate: 'asc' } });
    const v = await this.vouchers([...bills.map((x) => x.journalEntryId), ...notes.map((x) => x.journalEntryId)]);
    const rows = [
      ...bills.map((x) => ({ date: fmtDate(x.billDate), type: 'Bill', voucher: v.get(x.journalEntryId)!, supplier: x.supplierName, gstin: x.supplierGstin ?? '', invoiceNo: x.supplierInvoiceNo, taxable: Number(x.taxable), cgst: Number(x.cgst), sgst: Number(x.sgst), igst: Number(x.igst), total: Number(x.total) })),
      ...notes.map((x) => ({ date: fmtDate(x.returnDate), type: 'Debit note', voucher: v.get(x.journalEntryId)!, supplier: x.bill.supplierName, gstin: x.bill.supplierGstin ?? '', invoiceNo: x.bill.supplierInvoiceNo, taxable: -Number(x.taxable), cgst: -Number(x.cgst), sgst: -Number(x.sgst), igst: -Number(x.igst), total: -Number(x.total) })),
    ].sort((a, b) => a.date.localeCompare(b.date));
    const tot = (k: 'taxable' | 'cgst' | 'sgst' | 'igst' | 'total') => r2(rows.reduce((s, r) => s + r[k], 0));
    return { from: fmtDate(from), to: fmtDate(to), rows, totals: { taxable: tot('taxable'), cgst: tot('cgst'), sgst: tot('sgst'), igst: tot('igst'), total: tot('total') } };
  }

  /** Input tax credit actually booked, by supplier invoice, split into claimable and not claimable. */
  private async itcRows(orgId: string, from: Date, to: Date) {
    const bl = await this.prisma.purchaseBillLine.findMany({ where: { bill: { supplier: { organizationId: orgId }, status: 'POSTED', billDate: { gte: from, lte: to } } }, include: { bill: true } });
    const rl = await this.prisma.purchaseReturnLine.findMany({ where: { return: { bill: { supplier: { organizationId: orgId }, status: 'POSTED' }, returnDate: { gte: from, lte: to } } }, include: { billLine: true, return: { include: { bill: true } } } });
    type Row = { key: string; date: string; supplier: string; gstin: string; invoiceNo: string; kind: string; ok: Tax; no: Tax };
    type Tax = { cgst: number; sgst: number; igst: number };
    const map = new Map<string, Row>();
    const add = (key: string, base: Omit<Row, 'ok' | 'no' | 'key'>, eligible: boolean, sign: 1 | -1, l: { cgst: Prisma.Decimal; sgst: Prisma.Decimal; igst: Prisma.Decimal }) => {
      const r = map.get(key) ?? { key, ...base, ok: { cgst: 0, sgst: 0, igst: 0 }, no: { cgst: 0, sgst: 0, igst: 0 } };
      const t = eligible ? r.ok : r.no;
      t.cgst += sign * toPaise(Number(l.cgst)); t.sgst += sign * toPaise(Number(l.sgst)); t.igst += sign * toPaise(Number(l.igst)); map.set(key, r);
    };
    for (const l of bl) add(`B${l.billId}`, { date: fmtDate(l.bill.billDate), supplier: l.bill.supplierName, gstin: l.bill.supplierGstin ?? '', invoiceNo: l.bill.supplierInvoiceNo, kind: 'Bill' }, l.itcEligible, 1, l);
    for (const l of rl) add(`R${l.returnId}`, { date: fmtDate(l.return.returnDate), supplier: l.return.bill.supplierName, gstin: l.return.bill.supplierGstin ?? '', invoiceNo: l.return.bill.supplierInvoiceNo, kind: 'Debit note' }, l.billLine.itcEligible, -1, l);
    const rows = [...map.values()].sort((a, b) => a.date.localeCompare(b.date)).filter((r) => [...Object.values(r.ok), ...Object.values(r.no)].some((x) => x !== 0));
    return rows;
  }

  @Get('reports/itc')
  @Require('purchases', 'view')
  async itc(@Query(new ZodPipe(rangeQ)) q: z.infer<typeof rangeQ>, @CurrentUser() me: Principal) {
    const { from, to } = this.range(q);
    const rows = await this.itcRows(me.organizationId, from, to);
    const out = rows.map((r) => ({ date: r.date, type: r.kind, supplier: r.supplier, gstin: r.gstin, invoiceNo: r.invoiceNo, cgst: toRupees(r.ok.cgst), sgst: toRupees(r.ok.sgst), igst: toRupees(r.ok.igst), blocked: toRupees(r.no.cgst + r.no.sgst + r.no.igst) }));
    const tot = (k: 'cgst' | 'sgst' | 'igst' | 'blocked') => r2(out.reduce((s, r) => s + r[k], 0));
    return { from: fmtDate(from), to: fmtDate(to), note: 'Tax marked "not claimable" on a bill is added to the cost of the purchase and is not in the credit columns.', rows: out, totals: { cgst: tot('cgst'), sgst: tot('sgst'), igst: tot('igst'), blocked: tot('blocked') } };
  }

  /** Output tax less input credit, with the statutory set-off order. A working summary for your CA, not a return. */
  @Get('reports/gst-summary')
  @Require('accounts', 'view')
  async gstSummary(@Query(new ZodPipe(rangeQ)) q: z.infer<typeof rangeQ>, @CurrentUser() me: Principal) {
    const { from, to } = this.range(q);
    const inv = await this.prisma.invoice.aggregate({ where: { customer: { organizationId: me.organizationId }, status: 'ISSUED', invoiceDate: { gte: from, lte: to } }, _sum: { taxable: true, cgst: true, sgst: true, igst: true } });
    const cn = await this.prisma.creditNote.aggregate({ where: { invoice: { customer: { organizationId: me.organizationId } }, noteDate: { gte: from, lte: to } }, _sum: { taxable: true, cgst: true, sgst: true, igst: true } });
    const n = (d: Prisma.Decimal | null | undefined) => toPaise(Number(d ?? 0));
    const sales = { taxable: n(inv._sum.taxable) - n(cn._sum.taxable), cgst: n(inv._sum.cgst) - n(cn._sum.cgst), sgst: n(inv._sum.sgst) - n(cn._sum.sgst), igst: n(inv._sum.igst) - n(cn._sum.igst) };
    const itcRows = await this.itcRows(me.organizationId, from, to);
    const itc = itcRows.reduce((a, r) => ({ cgst: a.cgst + r.ok.cgst, sgst: a.sgst + r.ok.sgst, igst: a.igst + r.ok.igst }), { cgst: 0, sgst: 0, igst: 0 });
    const { payInCash, creditLeft } = setOff({ cgst: sales.cgst, sgst: sales.sgst, igst: sales.igst }, itc);
    const ledger = await this.prisma.$queryRaw<{ k: string; d: bigint; c: bigint }[]>`
      SELECT a.system_key AS k, CAST(COALESCE(SUM(l.debit*100),0) AS SIGNED) AS d, CAST(COALESCE(SUM(l.credit*100),0) AS SIGNED) AS c
      FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
      WHERE a.system_key IN ('CGST_IN','SGST_IN','IGST_IN') AND e.entry_date BETWEEN ${from} AND ${to} GROUP BY a.system_key`;
    const led = (k: string) => { const r = ledger.find((x) => x.k === k); return r ? Number(r.d) - Number(r.c) : 0; };
    const money = (t: { cgst: number; sgst: number; igst: number }) => ({ cgst: toRupees(t.cgst), sgst: toRupees(t.sgst), igst: toRupees(t.igst) });
    return {
      from: fmtDate(from), to: fmtDate(to),
      note: 'Working summary for your CA. It does not include reverse charge, import of goods, TDS/TCS, ITC reversals under rules 42/43, or credit carried from earlier months.',
      outward: { taxable: toRupees(sales.taxable), ...money(sales) }, inputCredit: money(itc), payInCash: money(payInCash), creditCarriedForward: money(creditLeft),
      ledgerCheck: { ...money({ cgst: led('CGST_IN'), sgst: led('SGST_IN'), igst: led('IGST_IN') }), agrees: led('CGST_IN') === itc.cgst && led('SGST_IN') === itc.sgst && led('IGST_IN') === itc.igst },
    };
  }
}

function addDays(date: string, days: number) {
  const d = toDate(date); d.setUTCDate(d.getUTCDate() + days); return fmtDate(d);
}
