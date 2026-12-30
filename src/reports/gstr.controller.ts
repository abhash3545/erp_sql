import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { toDate, fmtDate as d } from '../common/dates';
import { ZodPipe } from '../common/zod.pipe';
import { setOff, toPaise } from '../invoices/gst';
import { PrismaService } from '../prisma/prisma.service';

const monthQ = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });
const einv = z.strictObject({ irn: z.string().trim().regex(/^[0-9a-fA-F]{64}$/, 'IRN is 64 hexadecimal characters'), irnDate: z.iso.date(), ackNo: z.string().trim().min(5).max(30) });
const r2 = (p: number) => p / 100;
const bounds = (m: string) => { const [y, mo] = m.split('-').map(Number); return { from: new Date(Date.UTC(y, mo - 1, 1)), to: new Date(Date.UTC(y, mo, 0)) }; };

type Row = { taxable: number; cgst: number; sgst: number; igst: number };
const zero = (): Row => ({ taxable: 0, cgst: 0, sgst: 0, igst: 0 });
const addTo = (a: Row, b: Row, sign = 1) => { a.taxable += sign * b.taxable; a.cgst += sign * b.cgst; a.sgst += sign * b.sgst; a.igst += sign * b.igst; };
const fin = (a: Row) => ({ taxable: r2(a.taxable), cgst: r2(a.cgst), sgst: r2(a.sgst), igst: r2(a.igst) });

/**
 * GST working summaries laid out like the return tables, so a CA can key or upload them.
 * These are not portal JSON files and nothing here files a return.
 */
@Controller('gst')
export class GstrController {
  constructor(private readonly prisma: PrismaService) {}

  private async outward(orgId: string, from: Date, to: Date) {
    const invs = await this.prisma.invoice.findMany({ where: { customer: { organizationId: orgId }, status: 'ISSUED', invoiceDate: { gte: from, lte: to } }, include: { lines: true }, orderBy: { number: 'asc' } });
    const notes = await this.prisma.creditNote.findMany({ where: { invoice: { customer: { organizationId: orgId } }, noteDate: { gte: from, lte: to } }, include: { invoice: true, lines: { include: { invoiceLine: true } } }, orderBy: { number: 'asc' } });
    return { invs, notes };
  }

  @Get('gstr1')
  @Require('accounts', 'view')
  async gstr1(@Query(new ZodPipe(monthQ)) q: z.infer<typeof monthQ>, @CurrentUser() me: Principal) {
    const { from, to } = bounds(q.month);
    const { invs, notes } = await this.outward(me.organizationId, from, to);
    const t = (x: { taxable: unknown; cgst: unknown; sgst: unknown; igst: unknown }): Row => ({ taxable: toPaise(Number(x.taxable)), cgst: toPaise(Number(x.cgst)), sgst: toPaise(Number(x.sgst)), igst: toPaise(Number(x.igst)) });
    const taxedLines = (i: (typeof invs)[number]) => i.lines.filter((l) => Number(l.gstRate) > 0);

    const b2b = invs.filter((i) => i.customerGstin && taxedLines(i).length).map((i) => {
      const s = zero(); for (const l of taxedLines(i)) addTo(s, t(l));
      return { invoice: i.number, date: d(i.invoiceDate), gstin: i.customerGstin, customer: i.customerName, placeOfSupply: i.placeOfSupply, invoiceValue: Number(i.total), ...fin(s) };
    });
    // B2C: grouped by place of supply and rate. (Inter-state invoices above 2.5 lakh belong in B2CL: listed separately.)
    const b2cMap = new Map<string, Row & { pos: string; rate: number; type: string }>(); const b2cl: unknown[] = [];
    for (const i of invs.filter((x) => !x.customerGstin)) {
      const inter = i.supplierStateCode !== i.placeOfSupply;
      if (inter && Number(i.total) > 250000 && taxedLines(i).length) { const s = zero(); for (const l of taxedLines(i)) addTo(s, t(l)); b2cl.push({ invoice: i.number, date: d(i.invoiceDate), placeOfSupply: i.placeOfSupply, invoiceValue: Number(i.total), ...fin(s) }); continue; }
      for (const l of taxedLines(i)) { const k = `${i.placeOfSupply}|${Number(l.gstRate)}`; const r = b2cMap.get(k) ?? { ...zero(), pos: i.placeOfSupply, rate: Number(l.gstRate), type: inter ? 'Inter-state' : 'Intra-state' }; addTo(r, t(l)); b2cMap.set(k, r); }
    }
    const b2cs = [...b2cMap.values()].map((r) => ({ placeOfSupply: r.pos, type: r.type, rate: r.rate, ...fin(r) }));

    const cdn = notes.map((n) => { const s = zero(); for (const l of n.lines) if (Number(l.invoiceLine.gstRate) > 0) addTo(s, t(l)); return { note: n.number, date: d(n.noteDate), against: n.invoice.number, registered: !!n.invoice.customerGstin, gstin: n.invoice.customerGstin ?? '', customer: n.invoice.customerName, noteValue: Number(n.total), ...fin(s) }; });
    const cdnr = cdn.filter((x) => x.registered), cdnur = cdn.filter((x) => !x.registered);

    // Exempt / nil-rated supplies (bill of supply, or lines at 0%).
    const ex = { interReg: 0, interUnreg: 0, intraReg: 0, intraUnreg: 0 };
    for (const i of invs) for (const l of i.lines.filter((x) => Number(x.gstRate) === 0)) {
      const k = (i.supplierStateCode !== i.placeOfSupply ? 'inter' : 'intra') + (i.customerGstin ? 'Reg' : 'Unreg') as keyof typeof ex; ex[k] += toPaise(Number(l.taxable));
    }
    for (const n of notes) for (const l of n.lines.filter((x) => Number(x.invoiceLine.gstRate) === 0)) {
      const k = (n.invoice.supplierStateCode !== n.invoice.placeOfSupply ? 'inter' : 'intra') + (n.invoice.customerGstin ? 'Reg' : 'Unreg') as keyof typeof ex; ex[k] -= toPaise(Number(l.taxable));
    }

    const hsn = new Map<string, { hsn: string; rate: number; bags: number } & Row>();
    const addH = (h: string, rate: number, bags: number, x: Row, sign: 1 | -1) => { const k = `${h}|${rate}`; const r = hsn.get(k) ?? { hsn: h, rate, bags: 0, ...zero() }; r.bags += sign * bags; addTo(r, x, sign); hsn.set(k, r); };
    for (const i of invs) for (const l of i.lines) addH(l.hsnCode, Number(l.gstRate), l.bags, t(l), 1);
    for (const n of notes) for (const l of n.lines) addH(l.invoiceLine.hsnCode, Number(l.invoiceLine.gstRate), l.bags, t(l), -1);
    const cancelled = await this.prisma.invoice.count({ where: { customer: { organizationId: me.organizationId }, status: 'CANCELLED', invoiceDate: { gte: from, lte: to } } });

    return {
      month: q.month, gstin: invs[0]?.supplierGstin ?? null,
      note: 'Working summary laid out like GSTR-1 for your CA. It is not a portal upload file and does not file a return. Cancelled invoices are left out.',
      b2b, b2cl, b2cs, cdnr, cdnur,
      exempt: { interRegistered: r2(ex.interReg), interUnregistered: r2(ex.interUnreg), intraRegistered: r2(ex.intraReg), intraUnregistered: r2(ex.intraUnreg) },
      hsn: [...hsn.values()].map((r) => ({ hsn: r.hsn, rate: r.rate, bags: r.bags, ...fin(r) })),
      counts: { invoices: invs.length, creditNotes: notes.length, cancelledInvoices: cancelled },
    };
  }

  @Get('gstr3b')
  @Require('accounts', 'view')
  async gstr3b(@Query(new ZodPipe(monthQ)) q: z.infer<typeof monthQ>, @CurrentUser() me: Principal) {
    const { from, to } = bounds(q.month);
    const { invs, notes } = await this.outward(me.organizationId, from, to);
    const taxed = zero(); let nil = 0;
    for (const i of invs) for (const l of i.lines) { if (Number(l.gstRate) > 0) addTo(taxed, { taxable: toPaise(Number(l.taxable)), cgst: toPaise(Number(l.cgst)), sgst: toPaise(Number(l.sgst)), igst: toPaise(Number(l.igst)) }); else nil += toPaise(Number(l.taxable)); }
    for (const n of notes) for (const l of n.lines) { if (Number(l.invoiceLine.gstRate) > 0) addTo(taxed, { taxable: toPaise(Number(l.taxable)), cgst: toPaise(Number(l.cgst)), sgst: toPaise(Number(l.sgst)), igst: toPaise(Number(l.igst)) }, -1); else nil -= toPaise(Number(l.taxable)); }
    const itc = await this.prisma.journalLine.groupBy({ by: ['accountId'], where: { account: { systemKey: { in: ['CGST_IN', 'SGST_IN', 'IGST_IN'] } }, entry: { entryDate: { gte: from, lte: to }, financialYear: { organizationId: me.organizationId } } }, _sum: { debit: true, credit: true } });
    const accs = await this.prisma.account.findMany({ where: { systemKey: { in: ['CGST_IN', 'SGST_IN', 'IGST_IN'] } }, select: { id: true, systemKey: true } });
    const net = (k: string) => { const id = accs.find((a) => a.systemKey === k)?.id; const x = itc.find((r) => r.accountId === id); return x ? toPaise(Number(x._sum.debit ?? 0)) - toPaise(Number(x._sum.credit ?? 0)) : 0; };
    const credit = { cgst: Math.max(0, net('CGST_IN')), sgst: Math.max(0, net('SGST_IN')), igst: Math.max(0, net('IGST_IN')) };
    const res = setOff({ cgst: taxed.cgst, sgst: taxed.sgst, igst: taxed.igst }, credit);
    const h = (x: { cgst: number; sgst: number; igst: number }) => ({ cgst: r2(x.cgst), sgst: r2(x.sgst), igst: r2(x.igst) });
    return {
      month: q.month,
      note: 'Working summary for your CA. Input credit is the movement on the input GST accounts for the month, so it assumes every purchase credit is claimable. Reversals for exempt sales (rules 42/43), reverse charge and GSTR-2B matching are not handled.',
      outwardTaxable: fin(taxed), nilRatedExempt: r2(nil),
      inputCredit: h(credit), taxPayableAfterCredit: h(res.payInCash), creditCarriedForward: h(res.creditLeft),
    };
  }

}
