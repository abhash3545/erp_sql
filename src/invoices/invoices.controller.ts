import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import PDFDocument from 'pdfkit';
import { InvoiceService } from './invoice.service';
import { renderInvoicePage, type InvoicePdfData } from './invoice-pdf';
import { z } from 'zod';
import { JournalService, type Line } from '../accounting/journal.service';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { assertNotFuture, fmtDate, isoDate, today, toDate } from '../common/dates';
import { json } from '../common/json';
import { ZodPipe } from '../common/zod.pipe';
import { orderNo } from '../orders/orders.controller';
import { dispatchNo } from '../orders/dispatch.controller';
import { syncOrderStatus } from '../orders/order-status';
import { PrismaService } from '../prisma/prisma.service';
import { StockService } from '../stock/stock.service';
import { amountInWords, lineTax, sumTax, toPaise, toRupees } from './gst';

const NO_LOCATION = '00000000-0000-0000-0000-000000000000';
const createBody = z.strictObject({ dispatchId: z.uuid(), invoiceDate: isoDate.optional() });
const narrationBody = z.strictObject({ narration: z.string().trim().max(1000) });
const einvBody = z.strictObject({ irn: z.string().trim().regex(/^[0-9a-fA-F]{64}$/, 'IRN is 64 hexadecimal characters'), irnDate: isoDate, ackNo: z.string().trim().min(5).max(30) });
const cancelBody = z.strictObject({ reason: z.string().trim().min(5).max(500) });
const noteBody = z.strictObject({
  invoiceId: z.uuid(), noteDate: isoDate, reason: z.string().trim().min(5).max(500), restock: z.boolean(), restockLocationId: z.uuid().optional(),
  lines: z.array(z.strictObject({ invoiceLineId: z.uuid(), bags: z.coerce.number().int().min(1).max(100_000) })).min(1).max(50),
});
const rangeQ = z.object({ from: isoDate.optional(), to: isoDate.optional() });

@Controller('invoices')
export class InvoicesController {
  constructor(private readonly prisma: PrismaService, private readonly books: JournalService, private readonly stock: StockService, private readonly invoices: InvoiceService) {}

  private scope(me: Principal): Prisma.InvoiceWhereInput {
    const base: Prisma.InvoiceWhereInput = { customer: { organizationId: me.organizationId } };
    if (me.role === 'Outlet Manager') return { ...base, locationId: me.locationId ?? NO_LOCATION };
    if (me.role === 'Sales Executive') return { ...base, customer: { organizationId: me.organizationId, assignedExecutiveId: me.employeeId ?? NO_LOCATION } };
    return base;
  }

  @Get()
  @Require('invoices', 'view')
  async list(@CurrentUser() me: Principal) {
    const rows = await this.prisma.invoice.findMany({ where: this.scope(me), include: { order: { select: { number: true } } }, orderBy: { createdAt: 'desc' }, take: 500 });
    return rows.map((i) => ({ id: i.id, number: i.number, date: fmtDate(i.invoiceDate), customer: i.customerName, order: orderNo(i.order.number), taxable: Number(i.taxable), tax: Number(i.cgst) + Number(i.sgst) + Number(i.igst), total: Number(i.total), docType: i.docType, status: i.status, irn: i.irn ? 'Yes' : '', gstin: i.customerGstin ?? '' }));
  }

  /** Everything the printed invoice needs, from the stored snapshot. */
  async fullInvoice(me: Principal, id: string) {
    const i = await this.prisma.invoice.findFirst({ where: { id, ...this.scope(me) }, include: { lines: { orderBy: { id: 'asc' } }, creditNotes: { select: { number: true, total: true } }, dispatch: true, order: { select: { number: true } } } });
    if (!i) throw new NotFoundException('Invoice not found');
    const company = await this.prisma.organization.findUniqueOrThrow({ where: { id: me.organizationId } });
    const loc = await this.prisma.location.findUniqueOrThrow({ where: { id: i.locationId } });
    return {
      id: i.id, number: i.number, docType: i.docType, status: i.status, date: fmtDate(i.invoiceDate), dueDate: fmtDate(i.dueDate), order: orderNo(i.order.number),
      supplier: { name: company.name, address: loc.address, gstin: i.supplierGstin, stateCode: i.supplierStateCode },
      customer: { name: i.customerName, address: i.customerAddress, gstin: i.customerGstin }, placeOfSupply: i.placeOfSupply, intraState: i.supplierStateCode === i.placeOfSupply,
      vehicleNo: i.dispatch.vehicleNo, narration: i.narration,
      lines: i.lines.map((l) => ({ id: l.id, description: l.description, hsn: l.hsnCode, bags: l.bags, rate: Number(l.rate), gstRate: Number(l.gstRate), taxable: Number(l.taxable), cgst: Number(l.cgst), sgst: Number(l.sgst), igst: Number(l.igst) })),
      taxable: Number(i.taxable), cgst: Number(i.cgst), sgst: Number(i.sgst), igst: Number(i.igst), roundOff: Number(i.roundOff), total: Number(i.total),
      amountInWords: amountInWords(toPaise(Number(i.total))), cancelReason: i.cancelReason, creditNotes: i.creditNotes.map((c) => ({ number: c.number, total: Number(c.total) })),
    };
  }

  @Get('reports/gst')
  @Require('invoices', 'view')
  async gst(@Query(new ZodPipe(rangeQ)) q: z.infer<typeof rangeQ>, @CurrentUser() me: Principal) {
    const from = toDate(q.from ?? `${today().slice(0, 8)}01`), to = toDate(q.to ?? today());
    const inv = await this.prisma.invoiceLine.findMany({ where: { invoice: { ...this.scope(me), status: 'ISSUED', invoiceDate: { gte: from, lte: to } } }, include: { invoice: { select: { placeOfSupply: true, supplierStateCode: true } } } });
    const cn = await this.prisma.creditNoteLine.findMany({ where: { creditNote: { invoice: this.scope(me), noteDate: { gte: from, lte: to } } }, include: { invoiceLine: { select: { hsnCode: true, gstRate: true } } } });
    const key = new Map<string, { hsn: string; gstRate: number; bags: number; taxable: number; cgst: number; sgst: number; igst: number }>();
    const add = (hsn: string, rate: number, sign: 1 | -1, bags: number, t: { taxable: Prisma.Decimal; cgst: Prisma.Decimal; sgst: Prisma.Decimal; igst: Prisma.Decimal }) => {
      const k = `${hsn}|${rate}`; const r = key.get(k) ?? { hsn, gstRate: rate, bags: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
      r.bags += sign * bags; r.taxable += sign * toPaise(Number(t.taxable)); r.cgst += sign * toPaise(Number(t.cgst)); r.sgst += sign * toPaise(Number(t.sgst)); r.igst += sign * toPaise(Number(t.igst)); key.set(k, r);
    };
    for (const l of inv) add(l.hsnCode, Number(l.gstRate), 1, l.bags, l);
    for (const l of cn) add(l.invoiceLine.hsnCode, Number(l.invoiceLine.gstRate), -1, l.bags, l);
    const rows = [...key.values()].map((r) => ({ ...r, taxable: toRupees(r.taxable), cgst: toRupees(r.cgst), sgst: toRupees(r.sgst), igst: toRupees(r.igst) }));
    const tot = rows.reduce((a, r) => ({ taxable: a.taxable + r.taxable, cgst: a.cgst + r.cgst, sgst: a.sgst + r.sgst, igst: a.igst + r.igst }), { taxable: 0, cgst: 0, sgst: 0, igst: 0 });
    return { from: fmtDate(from), to: fmtDate(to), note: 'Net of credit notes. This is a working summary for your CA, not a GST return.', rows, totals: { taxable: Math.round(tot.taxable * 100) / 100, cgst: Math.round(tot.cgst * 100) / 100, sgst: Math.round(tot.sgst * 100) / 100, igst: Math.round(tot.igst * 100) / 100 } };
  }

  @Get('credit-notes')
  @Require('invoices', 'view')
  async creditNotes(@CurrentUser() me: Principal) {
    const rows = await this.prisma.creditNote.findMany({ where: { invoice: this.scope(me) }, include: { invoice: { select: { number: true, customerName: true } } }, orderBy: { createdAt: 'desc' }, take: 500 });
    return rows.map((c) => ({ id: c.id, number: c.number, date: fmtDate(c.noteDate), invoice: c.invoice.number, customer: c.invoice.customerName, reason: c.reason, restock: c.restock ? 'Yes' : 'No', total: Number(c.total) }));
  }


  @Get(':id/pdf')
  @Require('invoices', 'view')
  async pdf(@Param('id', ParseUUIDPipe) id: string, @Query('narration') showNarration: string | undefined, @Query('copies') copiesQ: string | undefined, @CurrentUser() me: Principal, @Res() res: Response) {
    const i = await this.fullInvoice(me, id);
    const ir = await this.prisma.invoice.findUnique({ where: { id: i.id }, select: { irn: true, irnDate: true, ackNo: true, dispatch: { select: { lrNo: true, number: true, dispatchDate: true, ewayBillNo: true, driverName: true, driverMobile: true, vehicleNo: true, transporterName: true, transporterGstin: true } } } });
    const co = await this.prisma.organization.findUniqueOrThrow({ where: { id: me.organizationId } });
    const bo = await this.prisma.order.findFirst({ where: { invoices: { some: { id: i.id } } }, select: { buyerOrderNo: true } });
    const cu = await this.prisma.customer.findUnique({ where: { id: (await this.prisma.invoice.findUniqueOrThrow({ where: { id: i.id }, select: { customerId: true } })).customerId }, select: { district: true, stateCode: true } });
    const all = [['customer', 'ORIGINAL FOR RECIPIENT (CUSTOMER)'], ['transporter', 'DUPLICATE FOR TRANSPORTER'], ['seller', 'TRIPLICATE FOR SUPPLIER (SELLER)']] as const;
    const want = (copiesQ ?? 'all').split(',').map((x) => x.trim());
    const copies = want.includes('all') ? all : all.filter(([k]) => want.includes(k));
    if (!copies.length) throw new BadRequestException('copies: use all, or any of customer, transporter, seller');
    const doc = new PDFDocument({ size: 'A4', margin: 36 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
    const dsp = ir?.dispatch;
    const data: InvoicePdfData = {
      docType: i.docType, status: i.status, cancelReason: i.cancelReason, number: i.number, date: i.date, dueDate: i.dueDate, order: i.order, intraState: i.intraState, placeOfSupply: i.placeOfSupply,
      company: { name: i.supplier.name, address: i.supplier.address, gstin: i.supplier.gstin, stateCode: i.supplier.stateCode, phone: co.phone, email: co.email, bankName: co.bankName, bankAccount: co.bankAccount, bankIfsc: co.bankIfsc, bankBranch: co.bankBranch, terms: co.invoiceTerms, logo: co.logo ? Buffer.from(co.logo) : null },
      customer: i.customer, transport: { vehicle: dsp?.vehicleNo ?? i.vehicleNo, driver: dsp?.driverName ?? '-', driverMobile: dsp?.driverMobile, transporter: dsp?.transporterName, transporterGstin: dsp?.transporterGstin, eway: dsp?.ewayBillNo },
      lines: i.lines, taxable: i.taxable, cgst: i.cgst, sgst: i.sgst, igst: i.igst, roundOff: i.roundOff, total: i.total, amountInWords: i.amountInWords, narration: i.narration,
      extra: { lrNo: dsp?.lrNo ?? '', buyerOrderNo: bo?.buyerOrderNo ?? '', destination: cu?.district ?? '', buyerStateCode: i.placeOfSupply, dispatchNo: dsp ? dispatchNo(dsp.number) : '', dispatchDate: dsp ? fmtDate(dsp.dispatchDate) : '', creditDays: Math.max(0, Math.round((toDate(i.dueDate).getTime() - toDate(i.date).getTime()) / 86400000)) },
      irn: ir?.irn ? { irn: ir.irn, ackNo: ir.ackNo, ackDate: fmtDate(ir.irnDate!) } : null,
    };
    for (const [n, [, label]] of copies.entries()) { if (n > 0) doc.addPage(); renderInvoicePage(doc, data, label, showNarration !== '0'); }
    doc.end();
    const buf = await done;
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${i.number.replace(/\//g, '-')}.pdf"`, 'Content-Length': String(buf.length) }).end(buf);
  }

  @Get(':id')
  @Require('invoices', 'view')
  one(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) { return this.fullInvoice(me, id); }

  @Post()
  @Require('invoices', 'create')
  create(@Body(new ZodPipe(createBody)) b: z.infer<typeof createBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.invoices.issue(me, b, req.ip);
  }

  /** Narration is plain text outside the financial figures, so it stays editable on an issued invoice. Every change is logged. */
  /** The IRN comes from the government e-invoice portal. It is typed in here by hand and printed on the invoice; nothing is sent to the portal. */
  @Patch(':id/einvoice')
  @Require('invoices', 'create')
  async einvoice(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(einvBody)) b: z.infer<typeof einvBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    const i = await this.prisma.invoice.findFirst({ where: { id, ...this.scope(me) } });
    if (!i) throw new NotFoundException('Invoice not found');
    if (i.status === 'CANCELLED') throw new BadRequestException('A cancelled invoice cannot change');
    if (i.irn) throw new BadRequestException('This invoice already has an IRN');
    if (!i.customerGstin) throw new BadRequestException('An IRN applies to invoices to GST-registered customers');
    await this.prisma.invoice.update({ where: { id }, data: { irn: b.irn.toLowerCase(), irnDate: toDate(b.irnDate), ackNo: b.ackNo } });
    await audit(this.prisma, { userId: me.userId, action: 'INVOICE_IRN', entity: 'invoice', entityId: id, newValue: json(b), ip: req.ip });
    return { irn: b.irn.toLowerCase() };
  }

  @Patch(':id/narration')
  @Require('invoices', 'create')
  editNarration(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(narrationBody)) b: { narration: string }, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const i = await tx.invoice.findFirst({ where: { id, ...this.scope(me) } });
      if (!i) throw new NotFoundException('Invoice not found');
      if (i.status === 'CANCELLED') throw new BadRequestException('A cancelled invoice cannot change');
      const next = b.narration || null;
      await tx.invoice.update({ where: { id }, data: { narration: next } });
      await audit(tx, { userId: me.userId, action: 'INVOICE_NARRATION', entity: 'invoice', entityId: id, oldValue: json({ narration: i.narration }), newValue: json({ narration: next }), ip: req.ip });
      return { narration: next };
    });
  }

  @Post(':id/cancel')
  @Require('invoices', 'approve')
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(cancelBody)) b: { reason: string }, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const i = await tx.invoice.findFirst({ where: { id, ...this.scope(me) }, include: { creditNotes: true } });
      if (!i) throw new NotFoundException('Invoice not found');
      if (i.status === 'CANCELLED') throw new BadRequestException('Already cancelled');
      if (i.creditNotes.length) throw new BadRequestException('A credit note exists against this invoice. Cancelling is not possible.');
      const je = await tx.journalEntry.findUniqueOrThrow({ where: { id: i.journalEntryId }, include: { lines: true } });
      await this.books.post(tx, { type: 'REVERSAL', date: toDate(today()), narration: `Cancellation of ${i.number}: ${b.reason}`, userId: me.userId, locationId: i.locationId, refType: 'INVOICE', reversalOfId: je.id,
        lines: je.lines.map((l) => ({ accountId: l.accountId, customerId: l.customerId, debit: Number(l.credit), credit: Number(l.debit) })) });
      await tx.invoice.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: b.reason, cancelledAt: new Date() } });
      const order = await tx.order.findUniqueOrThrow({ where: { id: i.orderId } });
      if (order.status === 'INVOICED') await tx.order.update({ where: { id: order.id }, data: { status: 'DISPATCHED' } });
      await tx.orderEvent.create({ data: { orderId: i.orderId, userId: me.userId, action: 'INVOICE_CANCELLED', fromStatus: null, toStatus: null, note: `${i.number}: ${b.reason}` } });
      await audit(tx, { userId: me.userId, action: 'INVOICE_CANCEL', entity: 'invoice', entityId: id, newValue: json({ reason: b.reason }), ip: req.ip });
      return { status: 'CANCELLED' };
    });
  }

  /** Sales return: reduces what the customer owes, reverses the tax, and optionally puts the bags back in stock. */
  @Post('credit-notes')
  @Require('invoices', 'approve')
  createNote(@Body(new ZodPipe(noteBody)) b: z.infer<typeof noteBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    assertNotFuture(b.noteDate);
    return this.prisma.$transaction(async (tx) => {
      const i = await tx.invoice.findFirst({ where: { id: b.invoiceId, ...this.scope(me) }, include: { lines: { include: { creditLines: true } } } });
      if (!i) throw new NotFoundException('Invoice not found');
      if (i.status !== 'ISSUED') throw new BadRequestException('This invoice is cancelled');
      if (b.noteDate < fmtDate(i.invoiceDate)) throw new BadRequestException('noteDate: cannot be before the invoice date');
      if (b.restock && !b.restockLocationId) throw new BadRequestException('restockLocationId: required when the goods come back');
      if (b.restockLocationId) await tx.location.findFirstOrThrow({ where: { id: b.restockLocationId, organizationId: me.organizationId, isActive: true } });
      if (new Set(b.lines.map((l) => l.invoiceLineId)).size !== b.lines.length) throw new BadRequestException('A line appears twice');
      const intra = i.supplierStateCode === i.placeOfSupply;
      const calc = b.lines.map((l) => {
        const line = i.lines.find((x) => x.id === l.invoiceLineId);
        if (!line) throw new BadRequestException('A line does not belong to this invoice');
        const returned = line.creditLines.reduce((s, c) => s + c.bags, 0);
        if (l.bags > line.bags - returned) throw new BadRequestException(`Cannot return more than was invoiced (${line.bags}, already returned ${returned})`);
        return { line, bags: l.bags, t: lineTax(l.bags, toPaise(Number(line.rate)), Number(line.gstRate), intra) };
      });
      const tot = sumTax(calc.map((x) => x.t));
      const lines: Line[] = [{ accountId: await this.books.accountId(tx, 'SALES_RETURNS'), debit: toRupees(tot.taxable) }];
      if (tot.cgst) lines.push({ accountId: await this.books.accountId(tx, 'CGST_OUT'), debit: toRupees(tot.cgst) });
      if (tot.sgst) lines.push({ accountId: await this.books.accountId(tx, 'SGST_OUT'), debit: toRupees(tot.sgst) });
      if (tot.igst) lines.push({ accountId: await this.books.accountId(tx, 'IGST_OUT'), debit: toRupees(tot.igst) });
      if (tot.roundOff < 0) lines.push({ accountId: await this.books.accountId(tx, 'ROUND_OFF'), debit: toRupees(-tot.roundOff) });
      if (tot.roundOff > 0) lines.push({ accountId: await this.books.accountId(tx, 'ROUND_OFF'), credit: toRupees(tot.roundOff) });
      lines.push({ accountId: await this.books.accountId(tx, 'RECEIVABLE'), customerId: i.customerId, credit: toRupees(tot.total), dueDate: toDate(b.noteDate) });
      if (b.restock) {
        let cogs = 0;
        for (const x of calc) { const cost = await this.books.avgCost(tx, x.line.productId); if (cost) cogs += Math.round(x.bags * cost * 100); }
        if (cogs > 0) lines.push({ accountId: await this.books.accountId(tx, 'INVENTORY'), debit: toRupees(cogs) }, { accountId: await this.books.accountId(tx, 'COGS'), credit: toRupees(cogs) });
      }
      const je = await this.books.post(tx, { type: 'CREDIT_NOTE', date: toDate(b.noteDate), narration: `Credit note against ${i.number}: ${b.reason}`, userId: me.userId, locationId: i.locationId, refType: 'CREDIT_NOTE', lines });
      const note = await tx.creditNote.create({
        data: { number: je.number, invoiceId: i.id, noteDate: toDate(b.noteDate), reason: b.reason, restock: b.restock, restockLocationId: b.restockLocationId ?? null,
          taxable: toRupees(tot.taxable), cgst: toRupees(tot.cgst), sgst: toRupees(tot.sgst), igst: toRupees(tot.igst), roundOff: toRupees(tot.roundOff), total: toRupees(tot.total), journalEntryId: je.id, createdById: me.userId,
          lines: { create: calc.map((x) => ({ invoiceLineId: x.line.id, bags: x.bags, taxable: toRupees(x.t.taxable), cgst: toRupees(x.t.cgst), sgst: toRupees(x.t.sgst), igst: toRupees(x.t.igst) })) } },
      });
      if (b.restock) for (const x of calc) await this.stock.post(tx, { locationId: b.restockLocationId!, productId: x.line.productId, bags: x.bags, type: 'SALES_RETURN', postingDate: toDate(b.noteDate), refType: 'CREDIT_NOTE', refId: note.id, userId: me.userId, note: b.reason });
      await audit(tx, { userId: me.userId, action: 'CREDIT_NOTE_CREATE', entity: 'credit_note', entityId: note.id, newValue: json({ number: note.number, total: note.total, restock: b.restock }), ip: req.ip });
      return { id: note.id, number: note.number, total: Number(note.total) };
    });
  }
}
