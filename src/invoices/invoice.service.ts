import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { JournalService, type Line } from '../accounting/journal.service';
import { audit } from '../audit/audit';
import type { Principal } from '../auth/decorators';
import { assertNotFuture, today, toDate } from '../common/dates';
import { json } from '../common/json';
import { orderNo } from '../orders/orders.controller';
import { syncOrderStatus } from '../orders/order-status';
import { PrismaService } from '../prisma/prisma.service';
import { lineTax, sumTax, toPaise, toRupees } from './gst';

const NO_LOCATION = '00000000-0000-0000-0000-000000000000';
export type Actor = Pick<Principal, 'userId' | 'organizationId' | 'role' | 'locationId'>;

/** Issues the invoice for a dispatch: ledger entry, invoice rows and order status in one transaction. Used by the invoice screen and by automatic invoicing at dispatch. */
@Injectable()
export class InvoiceService {
  constructor(private readonly prisma: PrismaService, private readonly books: JournalService) {}

  issue(me: Actor, b: { dispatchId: string; invoiceDate?: string }, ip?: string, auto = false) {
    const date = b.invoiceDate ?? today();
    assertNotFuture(date);
    return this.prisma.$transaction(async (tx) => {
      const d = await tx.dispatch.findFirst({ where: { id: b.dispatchId, ...(me.role === 'Outlet Manager' ? { locationId: me.locationId ?? NO_LOCATION } : {}), order: { customer: { organizationId: me.organizationId } } },
        include: { lines: { include: { orderLine: { include: { product: true } } } }, order: { include: { customer: true } }, location: true, invoices: { where: { status: 'ISSUED' } } } });
      if (!d) throw new NotFoundException('Dispatch not found');
      if (d.invoices.length) throw new BadRequestException('This dispatch already has an invoice');
      const org = await tx.organization.findUniqueOrThrow({ where: { id: me.organizationId } });
      const c = d.order.customer;
      const supplierState = d.location.stateCode; const supplierGstin = d.location.gstin ?? org.gstin;
      const intra = supplierState === c.stateCode;
      const items = d.lines.map((l) => ({ l, bags: l.deliveredBags ?? l.bags })).filter((x) => x.bags > 0);
      if (!items.length) throw new BadRequestException('Nothing was delivered on this dispatch');
      if (items.some((x) => x.l.orderLine.approvedRate === null)) throw new BadRequestException('The order has no approved rates');
      const calc = items.map((x) => ({ ...x, t: lineTax(x.bags, toPaise(Number(x.l.orderLine.approvedRate)), Number(x.l.orderLine.product.gstRate), intra) }));
      const tot = sumTax(calc.map((x) => x.t));
      const due = new Date(toDate(date).getTime() + c.creditDays * 86400000);
      const R = await this.books.accountId(tx, 'RECEIVABLE');
      const lines: Line[] = [
        { accountId: R, customerId: c.id, debit: toRupees(tot.total), dueDate: due },
        { accountId: await this.books.accountId(tx, 'SALES'), credit: toRupees(tot.taxable) },
      ];
      if (tot.cgst) lines.push({ accountId: await this.books.accountId(tx, 'CGST_OUT'), credit: toRupees(tot.cgst) });
      if (tot.sgst) lines.push({ accountId: await this.books.accountId(tx, 'SGST_OUT'), credit: toRupees(tot.sgst) });
      if (tot.igst) lines.push({ accountId: await this.books.accountId(tx, 'IGST_OUT'), credit: toRupees(tot.igst) });
      if (tot.roundOff > 0) lines.push({ accountId: await this.books.accountId(tx, 'ROUND_OFF'), credit: toRupees(tot.roundOff) });
      if (tot.roundOff < 0) lines.push({ accountId: await this.books.accountId(tx, 'ROUND_OFF'), debit: toRupees(-tot.roundOff) });
      // Cost of the goods sold, at weighted average cost (skipped for products with no known cost).
      let cogs = 0;
      for (const x of calc) { const cost = await this.books.avgCost(tx, x.l.orderLine.productId); if (cost) cogs += Math.round(x.bags * cost * 100); }
      if (cogs > 0) {
        lines.push({ accountId: await this.books.accountId(tx, 'COGS'), debit: toRupees(cogs) }, { accountId: await this.books.accountId(tx, 'INVENTORY'), credit: toRupees(cogs) });
      }
      const je = await this.books.post(tx, { type: 'SALES_INVOICE', date: toDate(date), narration: `Sale to ${c.businessName} (${orderNo(d.order.number)})`, userId: me.userId, locationId: d.locationId, refType: 'INVOICE', lines });
      const inv = await tx.invoice.create({
        data: {
          number: je.number, docType: tot.cgst + tot.sgst + tot.igst > 0 ? 'TAX_INVOICE' : 'BILL_OF_SUPPLY', orderId: d.orderId, dispatchId: d.id, customerId: c.id, locationId: d.locationId,
          invoiceDate: toDate(date), dueDate: due, supplierStateCode: supplierState, supplierGstin, placeOfSupply: c.stateCode, customerGstin: c.gstin, customerName: c.businessName, narration: d.order.notes,
          customerAddress: `${c.address}, ${c.district}`, taxable: toRupees(tot.taxable), cgst: toRupees(tot.cgst), sgst: toRupees(tot.sgst), igst: toRupees(tot.igst),
          roundOff: toRupees(tot.roundOff), total: toRupees(tot.total), journalEntryId: je.id, createdById: me.userId,
          lines: { create: calc.map((x) => ({ productId: x.l.orderLine.productId, description: x.l.orderLine.product.name, hsnCode: x.l.orderLine.product.hsnCode, bags: x.bags, rate: Number(x.l.orderLine.approvedRate), gstRate: Number(x.l.orderLine.product.gstRate), taxable: toRupees(x.t.taxable), cgst: toRupees(x.t.cgst), sgst: toRupees(x.t.sgst), igst: toRupees(x.t.igst) })) },
        },
      });
      // Order moves to Invoiced once it is fully dispatched and every dispatch is invoiced.
      const open = await tx.dispatch.count({ where: { orderId: d.orderId, invoices: { none: { status: 'ISSUED' } } } });
      const status = await syncOrderStatus(tx, d.orderId);
      if (open === 0 && status === 'DISPATCHED') {
        await tx.order.update({ where: { id: d.orderId }, data: { status: 'INVOICED' } });
        await tx.orderEvent.create({ data: { orderId: d.orderId, userId: me.userId, action: 'INVOICED', fromStatus: 'DISPATCHED', toStatus: 'INVOICED', note: inv.number } });
      } else await tx.orderEvent.create({ data: { orderId: d.orderId, userId: me.userId, action: 'INVOICE_RAISED', fromStatus: null, toStatus: null, note: inv.number } });
      await audit(tx, { userId: me.userId, action: auto ? 'INVOICE_CREATE_AUTO' : 'INVOICE_CREATE', entity: 'invoice', entityId: inv.id, newValue: json({ number: inv.number, total: inv.total }), ip: ip });
      return { id: inv.id, number: inv.number, total: Number(inv.total) };
    });
  }
}
