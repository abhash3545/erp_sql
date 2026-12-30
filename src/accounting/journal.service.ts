import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma, VoucherType } from '@prisma/client';

export type Line = { accountId: string; customerId?: string | null; supplierId?: string | null; debit?: number; credit?: number; dueDate?: Date | null; memo?: string };
export type EntryInput = {
  type: VoucherType; date: Date; narration: string; userId: string; locationId?: string | null;
  refType?: string | null; refId?: string | null; reversalOfId?: string | null; lines: Line[];
};

const PREFIX: Record<VoucherType, string> = {
  JOURNAL: 'JV', PAYMENT: 'PV', RECEIPT: 'RV', CONTRA: 'CV', EXPENSE: 'EX', OPENING: 'OB',
  SALES_INVOICE: 'INV', CREDIT_NOTE: 'CN', DEBIT_NOTE: 'DN', REVERSAL: 'RE', PURCHASE_BILL: 'PB', CLOSING: 'CL',
};
export const paise = (n: number | string | Prisma.Decimal) => Math.round(Number(n) * 100);

/** The only code that writes accounting entries. Every business event goes through post(). */
@Injectable()
export class JournalService {
  async yearFor(tx: Prisma.TransactionClient, date: Date) {
    const fy = await tx.financialYear.findFirst({ where: { startDate: { lte: date }, endDate: { gte: date } } });
    if (!fy) throw new BadRequestException('No financial year exists for this date. Ask the owner to create it.');
    if (fy.isClosed) throw new BadRequestException(`Financial year ${fy.label} is closed`);
    return fy;
  }

  /** Gapless numbers per type and year: the increment commits or rolls back with the entry. */
  private async nextNumber(tx: Prisma.TransactionClient, type: VoucherType, fyId: string, label: string) {
    await tx.$executeRaw`
      INSERT INTO number_series (type, financial_year_id, last) VALUES (${type}, ${fyId}, 1)
      ON DUPLICATE KEY UPDATE last = last + 1`;
    // Our own write holds the row until the entry commits, so this read is the number we just took.
    const r = await tx.$queryRaw<{ last: number }[]>`SELECT last FROM number_series WHERE type = ${type} AND financial_year_id = ${fyId}`;
    return `${PREFIX[type]}/${label}/${String(r[0].last).padStart(5, '0')}`;
  }

  async accountId(tx: Prisma.TransactionClient, systemKey: string) {
    const a = await tx.account.findUnique({ where: { systemKey }, select: { id: true } });
    if (!a) throw new Error(`System account ${systemKey} is missing`);
    return a.id;
  }

  async post(tx: Prisma.TransactionClient, e: EntryInput) {
    const lines = e.lines.filter((l) => (l.debit ?? 0) > 0 || (l.credit ?? 0) > 0);
    const d = lines.reduce((s, l) => s + paise(l.debit ?? 0), 0);
    const c = lines.reduce((s, l) => s + paise(l.credit ?? 0), 0);
    if (lines.length < 2 || d !== c || d === 0) throw new BadRequestException('Entry does not balance: total debit must equal total credit');
    for (const l of lines) if ((l.debit ?? 0) > 0 && (l.credit ?? 0) > 0) throw new BadRequestException('A line cannot have both debit and credit');
    const fy = await this.yearFor(tx, e.date);
    const number = await this.nextNumber(tx, e.type, fy.id, fy.label);
    const accounts = await tx.account.findMany({ where: { id: { in: lines.map((l) => l.accountId) } }, select: { id: true, isActive: true, systemKey: true } });
    for (const l of lines) {
      const a = accounts.find((x) => x.id === l.accountId);
      if (!a || !a.isActive) throw new BadRequestException('Unknown or inactive account');
      if (l.customerId && a.systemKey !== 'RECEIVABLE') throw new BadRequestException('Only the customers (receivable) account can carry a customer');
      if (a.systemKey === 'RECEIVABLE' && !l.customerId) throw new BadRequestException('The customers account needs a customer on every line');
      if (l.supplierId && a.systemKey !== 'PAYABLE') throw new BadRequestException('Only the suppliers (payable) account can carry a supplier');
      if (a.systemKey === 'PAYABLE' && !l.supplierId) throw new BadRequestException('The suppliers account needs a supplier on every line');
    }
    const created = await tx.journalEntry.create({
      data: {
        number, type: e.type, entryDate: e.date, financialYearId: fy.id, narration: e.narration, locationId: e.locationId ?? null,
        refType: e.refType ?? null, refId: e.refId ?? null, reversalOfId: e.reversalOfId ?? null, createdById: e.userId,
        lines: { create: lines.map((l) => ({
          accountId: l.accountId, customerId: l.customerId ?? null, supplierId: l.supplierId ?? null, debit: l.debit ?? 0, credit: l.credit ?? 0,
          dueDate: l.dueDate ?? null, memo: l.memo ?? null })) },
      },
    });
    // The database cannot check "balanced at commit" here, so verify what was actually stored before the transaction ends.
    const chk = await tx.$queryRaw<{ d: string | null; c: string | null; n: bigint }[]>`SELECT CAST(SUM(debit * 100) AS CHAR) AS d, CAST(SUM(credit * 100) AS CHAR) AS c, COUNT(*) AS n FROM journal_lines WHERE entry_id = ${created.id}`;
    if (Number(chk[0]?.n ?? 0) < 2 || Number(chk[0]?.d) !== Number(chk[0]?.c) || Number(chk[0]?.d) === 0) throw new Error(`journal_entry_not_balanced: ${created.number}`);
    return created;
  }

  /** Weighted average cost of finished goods for a product, from stock movements that carried a cost. */
  async avgCost(tx: Prisma.TransactionClient, productId: string): Promise<number | null> {
    const r = await tx.$queryRaw<{ c: string | null }[]>`
      SELECT SUM(bags * unit_cost) / NULLIF(SUM(bags), 0) AS c FROM stock_movements
      WHERE product_id = ${productId} AND bags > 0 AND unit_cost IS NOT NULL`;
    return r[0]?.c ? Number(r[0].c) : null;
  }

  /** Books the value of a stock change. Skipped when no cost is known (see docs). */
  async stockValue(tx: Prisma.TransactionClient, p: {
    productId: string; bags: number; kind: 'RECEIPT' | 'OPENING' | 'LOSS' | 'COUNT'; date: Date; userId: string;
    locationId: string; refType: string; refId: string; narration: string; unitCost?: number | null;
  }) {
    const cost = p.unitCost ?? (await this.avgCost(tx, p.productId));
    if (!cost) return null;
    const amount = Math.round(Math.abs(p.bags) * cost * 100) / 100;
    if (amount <= 0) return null;
    const inv = await this.accountId(tx, 'INVENTORY');
    const other = await this.accountId(tx, p.bags > 0 ? (p.kind === 'OPENING' ? 'OPENING_EQUITY' : p.kind === 'RECEIPT' ? 'PRODUCTION' : 'COGS') : 'COGS');
    const lines: Line[] = p.bags > 0
      ? [{ accountId: inv, debit: amount }, { accountId: other, credit: amount }]
      : [{ accountId: other, debit: amount }, { accountId: inv, credit: amount }];
    return this.post(tx, { type: 'JOURNAL', date: p.date, narration: p.narration, userId: p.userId, locationId: p.locationId, refType: p.refType, refId: p.refId, lines });
  }

  /** Open receivable per customer with first-in-first-out settlement, and ageing from due dates. */
  async outstanding(tx: Prisma.TransactionClient | import('../prisma/prisma.service').PrismaService, asOf: Date, customerIds?: string[]) {
    const lines = await tx.journalLine.findMany({
      where: { customerId: customerIds ? { in: customerIds } : { not: null }, account: { systemKey: 'RECEIVABLE' }, entry: { entryDate: { lte: asOf } } },
      select: { customerId: true, debit: true, credit: true, dueDate: true, entry: { select: { entryDate: true, number: true } } },
      orderBy: [{ entry: { entryDate: 'asc' } }, { id: 'asc' }],
    });
    const by = new Map<string, typeof lines>();
    for (const l of lines) by.set(l.customerId!, [...(by.get(l.customerId!) ?? []), l]);
    const out = new Map<string, { balance: number; overdue: number; current: number; d1_30: number; d31_60: number; d61_90: number; d90p: number; advance: number }>();
    for (const [id, ls] of by) {
      let credit = ls.reduce((s, l) => s + paise(l.credit), 0);
      const open: { due: Date; amt: number }[] = [];
      for (const l of ls) {
        let amt = paise(l.debit);
        if (!amt) continue;
        const use = Math.min(credit, amt); credit -= use; amt -= use;
        if (amt > 0) open.push({ due: l.dueDate ?? l.entry.entryDate, amt });
      }
      const r = { balance: 0, overdue: 0, current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90p: 0, advance: credit / 100 };
      for (const o of open) {
        const days = Math.floor((asOf.getTime() - o.due.getTime()) / 86400000);
        const a = o.amt / 100;
        r.balance += a;
        if (days <= 0) r.current += a; else { r.overdue += a; if (days <= 30) r.d1_30 += a; else if (days <= 60) r.d31_60 += a; else if (days <= 90) r.d61_90 += a; else r.d90p += a; }
      }
      r.balance = Math.round((r.balance - r.advance) * 100) / 100;
      for (const k of ['overdue', 'current', 'd1_30', 'd31_60', 'd61_90', 'd90p'] as const) r[k] = Math.round(r[k] * 100) / 100;
      out.set(id, r);
    }
    return out;
  }

  /** Open payable per supplier. Payments settle the oldest bills first; ageing counts from each bill's due date. */
  async payables(tx: Prisma.TransactionClient | import('../prisma/prisma.service').PrismaService, asOf: Date, supplierIds?: string[]) {
    const lines = await tx.journalLine.findMany({
      where: { supplierId: supplierIds ? { in: supplierIds } : { not: null }, account: { systemKey: 'PAYABLE' }, entry: { entryDate: { lte: asOf } } },
      select: { supplierId: true, debit: true, credit: true, dueDate: true, entry: { select: { entryDate: true } } },
      orderBy: [{ entry: { entryDate: 'asc' } }, { id: 'asc' }],
    });
    const by = new Map<string, typeof lines>();
    for (const l of lines) by.set(l.supplierId!, [...(by.get(l.supplierId!) ?? []), l]);
    const out = new Map<string, { balance: number; overdue: number; current: number; d1_30: number; d31_60: number; d61_90: number; d90p: number; advance: number }>();
    for (const [id, ls] of by) {
      let paid = ls.reduce((s, l) => s + paise(l.debit), 0);
      const open: { due: Date; amt: number }[] = [];
      for (const l of ls) {
        let amt = paise(l.credit);
        if (!amt) continue;
        const use = Math.min(paid, amt); paid -= use; amt -= use;
        if (amt > 0) open.push({ due: l.dueDate ?? l.entry.entryDate, amt });
      }
      const r = { balance: 0, overdue: 0, current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90p: 0, advance: paid / 100 };
      for (const o of open) {
        const days = Math.floor((asOf.getTime() - o.due.getTime()) / 86400000);
        const a = o.amt / 100;
        r.balance += a;
        if (days <= 0) r.current += a; else { r.overdue += a; if (days <= 30) r.d1_30 += a; else if (days <= 60) r.d31_60 += a; else if (days <= 90) r.d61_90 += a; else r.d90p += a; }
      }
      r.balance = Math.round((r.balance - r.advance) * 100) / 100;
      for (const k of ['overdue', 'current', 'd1_30', 'd31_60', 'd61_90', 'd90p'] as const) r[k] = Math.round(r[k] * 100) / 100;
      out.set(id, r);
    }
    return out;
  }
}
