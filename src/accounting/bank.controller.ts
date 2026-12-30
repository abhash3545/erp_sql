import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { audit } from '../audit/audit';
import { CurrentUser, type Principal, Require } from '../auth/decorators';
import { fmtDate, toDate, today } from '../common/dates';
import { ZodPipe } from '../common/zod.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { JournalService, paise } from './journal.service';

const d = fmtDate;

const money = z.coerce.number().min(0).max(1_000_000_000).multipleOf(0.01);
const importBody = z.strictObject({
  accountId: z.uuid(),
  lines: z.array(z.strictObject({ date: z.iso.date(), description: z.string().trim().min(1).max(300), moneyOut: money.default(0), moneyIn: money.default(0) })).min(1).max(2000),
});
const matchBody = z.strictObject({ statementLineId: z.uuid(), journalLineId: z.uuid() });
const bookBody = z.strictObject({ otherAccountId: z.uuid(), narration: z.string().trim().max(300).optional() });
const chequeBody = z.strictObject({
  direction: z.enum(['RECEIVED', 'ISSUED']), chequeNo: z.string().trim().min(1).max(20), bankName: z.string().trim().max(100).optional(), chequeDate: z.iso.date(),
  amount: money.refine((v) => v > 0, 'must be more than zero'), customerId: z.uuid().optional(), supplierId: z.uuid().optional(), note: z.string().trim().max(300).optional(),
});
const decideBody = z.strictObject({ date: z.iso.date(), cashBankId: z.uuid().optional(), charge: money.optional(), reason: z.string().trim().max(300).optional() });
const gap = (a: Date, b: Date) => Math.abs(a.getTime() - b.getTime()) / 86_400_000;

/** Bank reconciliation (statement lines against ledger lines) and the cheque register. */
@Controller()
export class BankController {
  constructor(private readonly prisma: PrismaService, private readonly books: JournalService) {}

  private async bank(id: string, me: Principal) {
    const a = await this.prisma.account.findFirst({ where: { id, isBank: true } });
    if (!a) throw new BadRequestException('accountId: choose a bank account');
    return a;
  }

  @Post('bank/statements')
  @Require('accounts', 'create')
  async importStatement(@Body(new ZodPipe(importBody)) b: z.infer<typeof importBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    await this.bank(b.accountId, me);
    const bad = b.lines.findIndex((l) => (l.moneyOut > 0) === (l.moneyIn > 0));
    if (bad >= 0) throw new BadRequestException(`Line ${bad + 1}: give either money out or money in, not both and not neither`);
    const seen = new Map<string, number>();
    const data = b.lines.map((l) => {
      const base = `${l.date}|${l.description}|${l.moneyOut}|${l.moneyIn}`; const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
      return { organizationId: me.organizationId, accountId: b.accountId, txnDate: toDate(l.date), description: l.description, moneyOut: l.moneyOut, moneyIn: l.moneyIn, fingerprint: createHash('sha1').update(`${base}|${n}`).digest('hex'), createdBy: me.userId };
    });
    const r = await this.prisma.bankStatementLine.createMany({ data, skipDuplicates: true });
    await audit(this.prisma, { userId: me.userId, action: 'BANK_STATEMENT_IMPORT', entity: 'account', entityId: b.accountId, newValue: { added: r.count, skipped: data.length - r.count }, ip: req.ip });
    return { added: r.count, skipped: data.length - r.count };
  }

  /** What is still unmatched on both sides, so the two can be paired up. */
  @Get('bank/unmatched')
  @Require('accounts', 'view')
  async unmatched(@Query('accountId', new ZodPipe(z.uuid())) accountId: string, @CurrentUser() me: Principal) {
    await this.bank(accountId, me);
    const matched = (await this.prisma.bankStatementLine.findMany({ where: { accountId, matchedLineId: { not: null } }, select: { matchedLineId: true } })).map((x) => x.matchedLineId!);
    const [stmt, book] = await Promise.all([
      this.prisma.bankStatementLine.findMany({ where: { accountId, matchedLineId: null }, orderBy: { txnDate: 'asc' } }),
      this.prisma.journalLine.findMany({ where: { accountId, id: { notIn: matched } }, include: { entry: true }, orderBy: { entry: { entryDate: 'asc' } } }),
    ]);
    return {
      statement: stmt.map((x) => ({ id: x.id, date: d(x.txnDate), description: x.description, moneyOut: Number(x.moneyOut), moneyIn: Number(x.moneyIn) })),
      book: book.map((l) => ({ id: l.id, date: d(l.entry.entryDate), voucher: l.entry.number, narration: l.entry.narration, moneyIn: Number(l.debit), moneyOut: Number(l.credit) })),
    };
  }

  private async pair(tx: PrismaService | Parameters<Parameters<PrismaService['$transaction']>[0]>[0], accountId: string, statementLineId: string, journalLineId: string) {
    const s = await tx.bankStatementLine.findFirst({ where: { id: statementLineId, accountId } });
    const j = await tx.journalLine.findFirst({ where: { id: journalLineId, accountId }, include: { entry: true } });
    if (!s || !j) throw new BadRequestException('Both lines must belong to the same bank account');
    if (s.matchedLineId) throw new BadRequestException('This statement line is already matched');
    if (await tx.bankStatementLine.findFirst({ where: { matchedLineId: j.id } })) throw new BadRequestException('This ledger line is already matched');
    if (paise(s.moneyIn) !== paise(j.debit) || paise(s.moneyOut) !== paise(j.credit)) throw new BadRequestException('The amounts differ. Only lines with the same amount and direction can be matched.');
    await tx.bankStatementLine.update({ where: { id: s.id }, data: { matchedLineId: j.id, matchedAt: new Date() } });
  }

  @Post('bank/match')
  @Require('accounts', 'create')
  async match(@Body(new ZodPipe(matchBody)) b: z.infer<typeof matchBody>, @CurrentUser() me: Principal) {
    const s = await this.prisma.bankStatementLine.findFirst({ where: { id: b.statementLineId, organizationId: me.organizationId } });
    if (!s) throw new NotFoundException('Statement line not found');
    await this.pair(this.prisma, s.accountId, b.statementLineId, b.journalLineId);
    return { ok: true };
  }

  @Post('bank/unmatch/:id')
  @Require('accounts', 'create')
  async unmatch(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    const r = await this.prisma.bankStatementLine.updateMany({ where: { id, organizationId: me.organizationId, matchedLineId: { not: null } }, data: { matchedLineId: null, matchedAt: null } });
    if (!r.count) throw new NotFoundException('No matched line found');
    return { ok: true };
  }

  /** Pairs lines with the same amount and direction within 7 days, only where the choice is unambiguous. */
  @Post('bank/auto-match')
  @Require('accounts', 'create')
  async autoMatch(@Body(new ZodPipe(z.strictObject({ accountId: z.uuid() }))) b: { accountId: string }, @CurrentUser() me: Principal) {
    await this.bank(b.accountId, me);
    const { statement, book } = await this.unmatched(b.accountId, me);
    const taken = new Set<string>(); let matched = 0;
    for (const s of statement) {
      const cands = book.filter((j) => !taken.has(j.id) && paise(j.moneyIn) === paise(s.moneyIn) && paise(j.moneyOut) === paise(s.moneyOut) && gap(new Date(j.date), new Date(s.date)) <= 7);
      const rivals = statement.filter((x) => paise(x.moneyIn) === paise(s.moneyIn) && paise(x.moneyOut) === paise(s.moneyOut));
      if (cands.length === 1 && rivals.length === 1) { await this.pair(this.prisma, b.accountId, s.id, cands[0].id); taken.add(cands[0].id); matched++; }
    }
    return { matched };
  }

  /** Charges and interest that only the bank knows about: book them and match in one step. */
  @Post('bank/statement-lines/:id/book')
  @Require('accounts', 'create')
  book(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(bookBody)) b: z.infer<typeof bookBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.bankStatementLine.findFirst({ where: { id, organizationId: me.organizationId } });
      if (!s) throw new NotFoundException('Statement line not found');
      if (s.matchedLineId) throw new BadRequestException('Already matched');
      const other = await tx.account.findFirst({ where: { id: b.otherAccountId, isActive: true } });
      if (!other || ['RECEIVABLE', 'PAYABLE'].includes(other.systemKey ?? '') || other.id === s.accountId) throw new BadRequestException('otherAccountId: choose an expense, income or other ledger account (not customers or suppliers)');
      const out = Number(s.moneyOut) > 0; const amt = out ? Number(s.moneyOut) : Number(s.moneyIn);
      const e = await this.books.post(tx, { type: out ? 'PAYMENT' : 'RECEIPT', date: s.txnDate, narration: b.narration ?? `Bank: ${s.description}`, userId: me.userId, refType: 'VOUCHER',
        lines: out ? [{ accountId: other.id, debit: amt }, { accountId: s.accountId, credit: amt }] : [{ accountId: s.accountId, debit: amt }, { accountId: other.id, credit: amt }] });
      const line = await tx.journalLine.findFirstOrThrow({ where: { entryId: e.id, accountId: s.accountId } });
      await tx.bankStatementLine.update({ where: { id }, data: { matchedLineId: line.id, matchedAt: new Date() } });
      await audit(tx, { userId: me.userId, action: 'BANK_LINE_BOOKED', entity: 'journal_entry', entityId: e.id, newValue: { statementLine: id, amount: amt }, ip: req.ip });
      return { voucher: e.number };
    });
  }

  /** Book balance to bank balance. Everything is explained when `difference` is zero. */
  @Get('bank/reconciliation')
  @Require('accounts', 'view')
  async reconciliation(@Query('accountId', new ZodPipe(z.uuid())) accountId: string, @Query('statementBalance') sb: string | undefined, @CurrentUser() me: Principal) {
    const acct = await this.bank(accountId, me);
    const agg = await this.prisma.journalLine.aggregate({ where: { accountId, entry: { financialYear: { organizationId: me.organizationId } } }, _sum: { debit: true, credit: true } });
    const book = (paise(agg._sum.debit ?? 0) - paise(agg._sum.credit ?? 0)) / 100;
    const u = await this.unmatched(accountId, me);
    const sum = (xs: number[]) => xs.reduce((s, x) => s + paise(x), 0) / 100;
    const depositsInTransit = sum(u.book.map((x) => x.moneyIn)), outstandingPayments = sum(u.book.map((x) => x.moneyOut));
    const bankOnlyIn = sum(u.statement.map((x) => x.moneyIn)), bankOnlyOut = sum(u.statement.map((x) => x.moneyOut));
    const derived = Math.round((book - depositsInTransit + outstandingPayments + bankOnlyIn - bankOnlyOut) * 100) / 100;
    const given = sb !== undefined && sb !== '' ? Number(sb) : null;
    return { account: `${acct.code} ${acct.name}`, bookBalance: book, depositsInTransit, outstandingPayments, bankOnlyIn, bankOnlyOut, balanceAsPerBank: derived, statementBalance: given, difference: given === null ? null : Math.round((given - derived) * 100) / 100, unmatchedStatement: u.statement.length, unmatchedBook: u.book.length };
  }

  // ───────── Cheques ─────────
  private async shape(rows: Awaited<ReturnType<PrismaService['cheque']['findMany']>>) {
    const cs = new Map((await this.prisma.customer.findMany({ where: { id: { in: rows.flatMap((r) => (r.customerId ? [r.customerId] : [])) } }, select: { id: true, businessName: true } })).map((c) => [c.id, c.businessName]));
    const ss = new Map((await this.prisma.supplier.findMany({ where: { id: { in: rows.flatMap((r) => (r.supplierId ? [r.supplierId] : [])) } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
    return rows.map((r) => ({ id: r.id, direction: r.direction === 'RECEIVED' ? 'Received' : 'Issued', chequeNo: r.chequeNo, bank: r.bankName ?? '', date: d(r.chequeDate), party: (r.customerId ? cs.get(r.customerId) : r.supplierId ? ss.get(r.supplierId) : '') ?? '', amount: Number(r.amount), status: r.status, hasVoucher: !!r.journalEntryId, bounceCharge: r.bounceCharge ? Number(r.bounceCharge) : null, note: r.note ?? '' }));
  }

  @Get('cheques')
  @Require('accounts', 'view')
  async cheques(@Query('status') status: string | undefined, @CurrentUser() me: Principal) {
    return this.shape(await this.prisma.cheque.findMany({ where: { organizationId: me.organizationId, ...(status ? { status } : {}) }, orderBy: [{ chequeDate: 'desc' }], take: 500 }));
  }

  /** For a post-dated cheque in hand, before any money has moved. Cheques paid through a receipt or payment are listed automatically. */
  @Post('cheques')
  @Require('accounts', 'create')
  async addCheque(@Body(new ZodPipe(chequeBody)) b: z.infer<typeof chequeBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    if ((b.direction === 'RECEIVED') !== !!b.customerId || (b.direction === 'ISSUED') !== !!b.supplierId || (b.customerId && b.supplierId)) throw new BadRequestException('Received cheques need a customer and issued cheques need a supplier');
    if (b.customerId) await this.prisma.customer.findFirstOrThrow({ where: { id: b.customerId, organizationId: me.organizationId } });
    if (b.supplierId) await this.prisma.supplier.findFirstOrThrow({ where: { id: b.supplierId, organizationId: me.organizationId } });
    const c = await this.prisma.cheque.create({ data: { organizationId: me.organizationId, direction: b.direction, chequeNo: b.chequeNo, bankName: b.bankName ?? null, chequeDate: toDate(b.chequeDate), amount: b.amount, customerId: b.customerId ?? null, supplierId: b.supplierId ?? null, note: b.note ?? null, createdBy: me.userId } });
    await audit(this.prisma, { userId: me.userId, action: 'CHEQUE_REGISTERED', entity: 'cheque', entityId: c.id, newValue: b, ip: req.ip });
    return { id: c.id };
  }

  private async load(id: string, me: Principal) {
    const c = await this.prisma.cheque.findFirst({ where: { id, organizationId: me.organizationId } });
    if (!c) throw new NotFoundException('Cheque not found');
    return c;
  }

  @Post('cheques/:id/deposit')
  @Require('accounts', 'create')
  async deposit(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    const c = await this.load(id, me);
    if (c.direction !== 'RECEIVED' || c.status !== 'PENDING') throw new BadRequestException('Only a received cheque that is still pending can be marked as deposited');
    await this.prisma.cheque.update({ where: { id }, data: { status: 'DEPOSITED' } });
    return { status: 'DEPOSITED' };
  }

  /** A cheque that came in through a receipt or payment is already booked, so clearing only changes its status. A registered post-dated cheque is booked now, into the chosen bank account. */
  @Post('cheques/:id/clear')
  @Require('accounts', 'create')
  clear(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(decideBody)) b: z.infer<typeof decideBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.cheque.findFirst({ where: { id, organizationId: me.organizationId } });
      if (!c) throw new NotFoundException('Cheque not found');
      if (!['PENDING', 'DEPOSITED'].includes(c.status)) throw new BadRequestException(`This cheque is already ${c.status.toLowerCase()}`);
      if (b.date > today()) throw new BadRequestException('date: cannot be in the future');
      let entryId = c.journalEntryId; let voucher: string | null = null;
      if (!entryId) {
        const cb = b.cashBankId && (await tx.account.findFirst({ where: { id: b.cashBankId, isBank: true } }));
        if (!cb) throw new BadRequestException('cashBankId: choose the bank account the cheque cleared in');
        const recv = c.direction === 'RECEIVED';
        const e = await this.books.post(tx, { type: recv ? 'RECEIPT' : 'PAYMENT', date: toDate(b.date), narration: `${recv ? 'Cheque received' : 'Cheque paid'} ${c.chequeNo}`, userId: me.userId, refType: 'VOUCHER',
          lines: recv ? [{ accountId: cb.id, debit: Number(c.amount) }, { accountId: await this.books.accountId(tx, 'RECEIVABLE'), customerId: c.customerId, credit: Number(c.amount), memo: 'Cheque' }]
            : [{ accountId: await this.books.accountId(tx, 'PAYABLE'), supplierId: c.supplierId, debit: Number(c.amount), memo: 'Cheque' }, { accountId: cb.id, credit: Number(c.amount) }] });
        entryId = e.id; voucher = e.number;
      }
      await tx.cheque.update({ where: { id }, data: { status: 'CLEARED', decidedOn: toDate(b.date), journalEntryId: entryId } });
      await audit(tx, { userId: me.userId, action: 'CHEQUE_CLEARED', entity: 'cheque', entityId: id, ip: req.ip });
      return { status: 'CLEARED', voucher };
    });
  }

  /** Reverses the money entry, so the customer owes the amount again (or the supplier is owed it again). A bank charge, if given, is booked against the same bank account. */
  @Post('cheques/:id/bounce')
  @Require('accounts', 'approve')
  bounce(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(decideBody)) b: z.infer<typeof decideBody>, @CurrentUser() me: Principal, @Req() req: Request) {
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.cheque.findFirst({ where: { id, organizationId: me.organizationId } });
      if (!c) throw new NotFoundException('Cheque not found');
      if (!['PENDING', 'DEPOSITED'].includes(c.status)) throw new BadRequestException(`This cheque is already ${c.status.toLowerCase()}`);
      if (b.date > today()) throw new BadRequestException('date: cannot be in the future');
      if (!b.reason) throw new BadRequestException('reason: please say why it bounced');
      let reversal: string | null = null;
      if (c.journalEntryId) {
        const e = await tx.journalEntry.findUniqueOrThrow({ where: { id: c.journalEntryId }, include: { lines: true } });
        const r = await this.books.post(tx, { type: 'REVERSAL', date: toDate(b.date), narration: `Cheque ${c.chequeNo} bounced: ${b.reason}`, userId: me.userId, locationId: e.locationId, refType: 'VOUCHER', reversalOfId: e.id,
          lines: e.lines.map((l) => ({ accountId: l.accountId, customerId: l.customerId, supplierId: l.supplierId, debit: Number(l.credit), credit: Number(l.debit) })) });
        reversal = r.number;
        if (b.charge && b.charge > 0) {
          const bankLine = (await tx.account.findMany({ where: { id: { in: e.lines.map((l) => l.accountId) }, isBank: true } }))[0];
          if (bankLine) {
            const fee = await tx.account.findFirstOrThrow({ where: { code: '6700' } });
            await this.books.post(tx, { type: 'PAYMENT', date: toDate(b.date), narration: `Bank charge for bounced cheque ${c.chequeNo}`, userId: me.userId, refType: 'VOUCHER', lines: [{ accountId: fee.id, debit: b.charge }, { accountId: bankLine.id, credit: b.charge }] });
          }
        }
      }
      await tx.cheque.update({ where: { id }, data: { status: 'BOUNCED', decidedOn: toDate(b.date), bounceCharge: b.charge ?? null, note: b.reason } });
      await audit(tx, { userId: me.userId, action: 'CHEQUE_BOUNCED', entity: 'cheque', entityId: id, newValue: { reason: b.reason, charge: b.charge ?? 0 }, ip: req.ip });
      return { status: 'BOUNCED', reversal };
    });
  }

  @Post('cheques/:id/cancel')
  @Require('accounts', 'create')
  async cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() me: Principal) {
    const c = await this.load(id, me);
    if (c.journalEntryId || c.status !== 'PENDING') throw new BadRequestException('Only a registered cheque with no voucher can be cancelled. For a booked cheque, mark it as bounced.');
    await this.prisma.cheque.update({ where: { id }, data: { status: 'CANCELLED', decidedOn: toDate(today()) } });
    return { status: 'CANCELLED' };
  }
}
