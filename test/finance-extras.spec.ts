import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { monthlyDepreciation } from '../src/accounting/assets.controller';
import { hashPassword } from '../src/auth/password';
import { PrismaService } from '../src/prisma/prisma.service';
import { resetRoles } from './reset-roles';
import { truncate } from './db-helpers';

describe('depreciation arithmetic', () => {
  it('straight line spreads cost less residual evenly and stops at the floor', () => {
    const a = { cost: 120000, residual: 12000, method: 'SLM', lifeYears: 5, wdvRate: null };
    expect(monthlyDepreciation(a, 0)).toBe(180000);
    expect(monthlyDepreciation(a, 10_800_000 - 100)).toBe(100); // only 1 rupee left of the depreciable amount
    expect(monthlyDepreciation(a, 10_800_000)).toBe(0);
  });
  it('reducing balance works on the remaining book value', () => {
    const a = { cost: 100000, residual: 0, method: 'WDV', lifeYears: null, wdvRate: 12 };
    expect(monthlyDepreciation(a, 0)).toBe(100000); // 12% of 1,00,000 / 12 = 1,000
    expect(monthlyDepreciation(a, 100000)).toBe(99000);
  });
});

describe('finance extras', () => {
  let app: INestApplication; let prisma: PrismaService; let orgId: string; let cust: string, supp: string, bank: string, cash: string, petty: string, expAcc: string, plant: string;
  const cookies: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const get = (url: string, who: string) => http().get(`/api/v1${url}`).set('Cookie', cookies[who]);
  const send = (m: 'post' | 'put' | 'patch' | 'delete', url: string, who: string) => http()[m](`/api/v1${url}`).set('X-Requested-With', 'akela').set('Cookie', cookies[who]);
  const D = (off: number) => new Date(Date.now() + 5.5 * 3600_000 - off * 86400000).toISOString().slice(0, 10);
  const person = async (key: string, roleName: string, mobile: string, extra: object = {}) => {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    await prisma.employee.create({ data: { organizationId: orgId, code: key, name: `P ${key}`, mobile, ...extra, user: { create: { roleId: role.id, passwordHash: await hashPassword('password-for-tests'), mustChangePassword: false } } } });
    const res = await http().post('/api/v1/auth/login').set('X-Requested-With', 'akela').send({ identifier: mobile, password: 'password-for-tests' }).expect(204);
    cookies[key] = String(res.headers['set-cookie'][0]).split(';')[0];
  };
  const bal = async (key: string) => { const a = await prisma.account.findUniqueOrThrow({ where: { systemKey: key } }); const r = await prisma.journalLine.aggregate({ where: { accountId: a.id }, _sum: { debit: true, credit: true } }); return Math.round((Number(r._sum.debit ?? 0) - Number(r._sum.credit ?? 0)) * 100) / 100; };
  const custBal = async () => { const r = await prisma.journalLine.aggregate({ where: { customerId: cust }, _sum: { debit: true, credit: true } }); return Number(r._sum.debit ?? 0) - Number(r._sum.credit ?? 0); };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication(); configureApp(app); await app.init();
    prisma = app.get(PrismaService); await resetRoles(prisma);
    await truncate(prisma, 'journal_lines, journal_entries, number_series, financial_years, cheques, bank_statement_lines, expense_claims, fixed_assets, depreciation_entries, tds_entries');
    orgId = (await prisma.organization.create({ data: { code: 'FIN', name: 'Fin Co', stateCode: '09', address: 'x' } })).id;
    await prisma.financialYear.create({ data: { organizationId: orgId, label: '2026-27', startDate: new Date('2026-04-01'), endDate: new Date('2027-03-31') } });
    await person('owner', 'Owner', '9890000001'); await person('acc', 'Accounts Manager', '9890000002'); await person('accountant', 'Accountant', '9890000003'); await person('se', 'Sales Executive', '9890000004');
    cust = (await prisma.customer.create({ data: { organizationId: orgId, name: 'F', businessName: 'Fin Cust', mobile: '9890000090', category: 'DEALER', address: 'x', district: 'x', stateCode: '09', creditLimit: 1e6, creditDays: 30 } })).id;
    supp = (await prisma.supplier.create({ data: { organizationId: orgId, name: 'Fin Supplier', address: 'x', stateCode: '09', pan: 'ABCDE1234F' } })).id;
    const acc = async (code: string) => (await prisma.account.findUniqueOrThrow({ where: { code } })).id;
    bank = await acc('1002'); cash = (await prisma.account.findUniqueOrThrow({ where: { systemKey: 'CASH' } })).id; petty = (await prisma.account.findUniqueOrThrow({ where: { systemKey: 'PETTY_CASH' } })).id; plant = await acc('1510');
    expAcc = (await prisma.account.findFirstOrThrow({ where: { group: { type: 'EXPENSE' }, systemKey: null, code: { notIn: ['6100'] } } })).id;
  });
  afterAll(async () => { await app.close(); });

  it('registers a cheque from a receipt, and a bounce reverses it and puts the debt back', async () => {
    await prisma.account.update({ where: { id: bank }, data: { isBank: true } });
    await send('post', '/payments/receipts', 'accountant').send({ customerId: cust, date: D(2), amount: 5000, mode: 'Cheque', cashBankId: bank, reference: '123456' }).expect(201);
    expect(await custBal()).toBe(-5000);
    const list = (await get('/cheques', 'acc').expect(200)).body;
    expect(list).toHaveLength(1); expect(list[0]).toMatchObject({ direction: 'Received', chequeNo: '123456', status: 'PENDING', amount: 5000, party: 'Fin Cust' });
    const id = list[0].id;
    await send('post', `/cheques/${id}/bounce`, 'accountant').send({ date: D(1), reason: 'Insufficient funds' }).expect(403);
    await send('post', `/cheques/${id}/bounce`, 'acc').send({ date: D(1) }).expect(400);
    const r = (await send('post', `/cheques/${id}/bounce`, 'acc').send({ date: D(1), reason: 'Insufficient funds', charge: 300 }).expect(201)).body;
    expect(r.reversal).toMatch(/^RE?V?/);
    expect(await custBal()).toBe(0);
    expect(await send('post', `/cheques/${id}/bounce`, 'acc').send({ date: D(1), reason: 'again' }).expect(400));
    const row = (await get('/cheques?status=BOUNCED', 'acc').expect(200)).body[0];
    expect(row.bounceCharge).toBe(300);
  });

  it('keeps a post-dated cheque out of the books until it clears', async () => {
    await send('post', '/cheques', 'accountant').send({ direction: 'RECEIVED', chequeNo: '777', chequeDate: D(0), amount: 2500, customerId: cust }).expect(201);
    await send('post', '/cheques', 'accountant').send({ direction: 'ISSUED', chequeNo: '778', chequeDate: D(0), amount: 100, customerId: cust }).expect(400);
    expect(await custBal()).toBe(0);
    const id = (await get('/cheques?status=PENDING', 'acc')).body[0].id;
    await send('post', `/cheques/${id}/deposit`, 'accountant').expect(201);
    await send('post', `/cheques/${id}/clear`, 'accountant').send({ date: D(0) }).expect(400); // needs a bank account
    await send('post', `/cheques/${id}/clear`, 'accountant').send({ date: D(0), cashBankId: bank }).expect(201);
    expect(await custBal()).toBe(-2500);
    await send('post', `/cheques/${id}/clear`, 'accountant').send({ date: D(0), cashBankId: bank }).expect(400);
  });

  it('reconciles a bank statement against the ledger', async () => {
    // bank ledger so far: +5000 -5000 (reversal) -300 (charge) +2500 = 2200
    const lines = [
      { date: D(2), description: 'CHQ DEP 123456', moneyIn: 5000 },
      { date: D(1), description: 'CHQ RET 123456', moneyOut: 5000 },
      { date: D(1), description: 'RETURN CHARGES', moneyOut: 300 },
      { date: D(0), description: 'CLG 777', moneyIn: 2500 },
      { date: D(0), description: 'SMS CHARGES', moneyOut: 25 },
    ];
    const imp = (await send('post', '/bank/statements', 'accountant').send({ accountId: bank, lines }).expect(201)).body;
    expect(imp).toEqual({ added: 5, skipped: 0 });
    expect((await send('post', '/bank/statements', 'accountant').send({ accountId: bank, lines }).expect(201)).body).toEqual({ added: 0, skipped: 5 });
    await send('post', '/bank/statements', 'accountant').send({ accountId: bank, lines: [{ date: D(0), description: 'x', moneyIn: 1, moneyOut: 1 }] }).expect(400);
    const am = (await send('post', '/bank/auto-match', 'accountant').send({ accountId: bank }).expect(201)).body;
    expect(am.matched).toBeGreaterThanOrEqual(2);
    let u = (await get(`/bank/unmatched?accountId=${bank}`, 'accountant').expect(200)).body;
    const sms = u.statement.find((x: { description: string }) => x.description === 'SMS CHARGES');
    expect(sms).toBeTruthy();
    const fee = (await prisma.account.findUniqueOrThrow({ where: { code: '6700' } })).id;
    await send('post', `/bank/statement-lines/${sms.id}/book`, 'accountant').send({ otherAccountId: (await prisma.account.findUniqueOrThrow({ where: { systemKey: 'RECEIVABLE' } })).id }).expect(400);
    await send('post', `/bank/statement-lines/${sms.id}/book`, 'accountant').send({ otherAccountId: fee }).expect(201);
    // Whatever is left (the two identical-amount pairs are ambiguous or already matched) must be matchable by hand
    u = (await get(`/bank/unmatched?accountId=${bank}`, 'accountant').expect(200)).body;
    for (const s of u.statement) {
      const j = u.book.find((b: { moneyIn: number; moneyOut: number }) => b.moneyIn === s.moneyIn && b.moneyOut === s.moneyOut);
      if (j) await send('post', '/bank/match', 'accountant').send({ statementLineId: s.id, journalLineId: j.id }).expect(201);
    }
    const rec = (await get(`/bank/reconciliation?accountId=${bank}&statementBalance=2175`, 'acc').expect(200)).body;
    expect(rec.bookBalance).toBe(2175); // 2200 less the 25 charge now booked
    expect(rec.difference).toBe(0);
    await send('post', '/bank/match', 'accountant').send({ statementLineId: sms.id, journalLineId: u.book[0]?.id ?? sms.id }).expect(400);
  });

  it('runs expense claims from request to payment, and keeps people from deciding their own', async () => {
    const c = (await send('post', '/claims', 'se').send({ date: D(1), accountId: expAcc, amount: 640, description: 'Fuel for visits' }).expect(201)).body;
    expect((await get('/claims', 'se').expect(200)).body).toHaveLength(1);
    expect((await get('/claims?scope=all', 'se').expect(200)).body).toHaveLength(1); // not allowed to widen, still only their own
    await send('post', `/claims/${c.id}/decide`, 'se').send({ approve: true }).expect(403);
    await send('post', `/claims/${c.id}/decide`, 'acc').send({ approve: false }).expect(400);
    await send('post', `/claims/${c.id}/pay`, 'accountant').send({ date: D(0), cashBankId: petty }).expect(400); // not approved yet
    await send('post', `/claims/${c.id}/decide`, 'acc').send({ approve: true }).expect(201);
    expect(await bal('CLAIMS_PAY')).toBe(-640);
    await send('post', `/claims/${c.id}/decide`, 'acc').send({ approve: true }).expect(400);
    await send('post', `/claims/${c.id}/pay`, 'accountant').send({ date: D(0), cashBankId: petty }).expect(201);
    expect(await bal('CLAIMS_PAY')).toBe(0); expect(await bal('PETTY_CASH')).toBe(-640);
    const other = (await send('post', '/claims', 'se').send({ date: D(1), accountId: expAcc, amount: 50, description: 'Tea' }).expect(201)).body;
    await send('post', `/claims/${other.id}/decide`, 'acc').send({ approve: false, note: 'No bill' }).expect(201);
    expect((await get('/claims?scope=all', 'acc')).body.find((x: { id: string }) => x.id === other.id).status).toBe('REJECTED');
  });

  it('depreciates assets once per month and never below the residual value', async () => {
    const lastMonth = new Date(Date.now() + 5.5 * 3600_000); lastMonth.setUTCDate(1); lastMonth.setUTCMonth(lastMonth.getUTCMonth() - 1);
    const m = lastMonth.toISOString().slice(0, 7);
    await send('post', '/assets', 'accountant').send({ code: 'M1', name: 'Mixer', purchaseDate: `${m}-01`, cost: 120000, residualValue: 12000, method: 'SLM', lifeYears: 5, assetAccountId: plant }).expect(403);
    await send('post', '/assets', 'acc').send({ code: 'M1', name: 'Mixer', purchaseDate: `${m}-01`, cost: 120000, residualValue: 12000, method: 'SLM', assetAccountId: plant }).expect(400);
    await send('post', '/assets', 'acc').send({ code: 'M1', name: 'Mixer', purchaseDate: `${m}-01`, cost: 120000, residualValue: 12000, method: 'SLM', lifeYears: 5, assetAccountId: plant }).expect(201);
    await send('post', '/assets', 'acc').send({ code: 'M1', name: 'Dup', purchaseDate: `${m}-01`, cost: 1000, method: 'SLM', lifeYears: 1, assetAccountId: plant }).expect(400);
    await send('post', '/assets/depreciate', 'acc').send({ month: new Date(Date.now() + 40 * 86400000).toISOString().slice(0, 7) }).expect(400);
    const r = (await send('post', '/assets/depreciate', 'acc').send({ month: m }).expect(201)).body;
    expect(r).toMatchObject({ posted: 1, total: 1800 });
    expect(await send('post', '/assets/depreciate', 'acc').send({ month: m }).expect(201).then((x) => x.body)).toMatchObject({ posted: 0, total: 0 });
    expect(await bal('DEPR_EXP')).toBe(1800); expect(await bal('ACC_DEP')).toBe(-1800);
    const a = (await get('/assets', 'acc').expect(200)).body[0];
    expect(a).toMatchObject({ accumulated: 1800, bookValue: 118200 });
  });

  it('records TDS against the supplier and deposits it', async () => {
    await send('post', '/tds', 'se').send({}).expect(403);
    const t = (await send('post', '/tds', 'accountant').send({ supplierId: supp, section: '194C', date: D(1), baseAmount: 50000, rate: 1 }).expect(201)).body;
    expect(t.tds).toBe(500); expect(await bal('TDS_PAY')).toBe(-500);
    await send('post', '/tds/deposit', 'accountant').send({ ids: [t.id], date: D(0), cashBankId: bank, challanNo: 'CH123' }).expect(403);
    await send('post', '/tds/deposit', 'acc').send({ ids: [t.id], date: D(0), cashBankId: cash, challanNo: 'CH123' }).expect(400);
    await send('post', '/tds/deposit', 'acc').send({ ids: [t.id], date: D(0), cashBankId: bank, challanNo: 'CH123' }).expect(201);
    expect(await bal('TDS_PAY')).toBe(0);
    await send('post', '/tds/deposit', 'acc').send({ ids: [t.id], date: D(0), cashBankId: bank, challanNo: 'CH123' }).expect(400);
    expect((await get('/tds', 'acc')).body[0]).toMatchObject({ status: 'Deposited', tds: 500, section: '194C' });
  });

  it('validates the e-invoice number and returns GST summaries', async () => {
    const m = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 7);
    const g1 = (await get(`/gst/gstr1?month=${m}`, 'acc').expect(200)).body;
    expect(g1).toMatchObject({ month: m, b2b: [], b2cs: [], hsn: [] });
    const g3 = (await get(`/gst/gstr3b?month=${m}`, 'acc').expect(200)).body;
    expect(g3.outwardTaxable.taxable).toBe(0);
    await get('/gst/gstr1?month=2026-13', 'acc').expect(400);
    await get(`/gst/gstr1?month=${m}`, 'se').expect(403);
    await send('patch', '/invoices/00000000-0000-4000-8000-000000000000/einvoice', 'acc').send({ irn: 'short', irnDate: D(0), ackNo: '12345' }).expect(400);
  });

  it('records a discount allowed to a customer, capped at what they owe', async () => {
    const recv = (await prisma.account.findUniqueOrThrow({ where: { systemKey: 'RECEIVABLE' } })).id; const sales = (await prisma.account.findUniqueOrThrow({ where: { systemKey: 'SALES' } })).id;
    const before = await custBal(); // earlier tests left this customer in credit
    await send('post', '/discounts', 'acc').send({ customerId: cust, date: D(0), amount: 100, reason: 'Quality complaint' }).expect(400);
    await send('post', '/accounting/vouchers', 'acc').send({ type: 'JOURNAL', date: D(2), narration: 'Sale 200', lines: [{ accountId: recv, customerId: cust, debit: 200 + -before }, { accountId: sales, credit: 200 + -before }] }).expect(201);
    await send('post', '/discounts', 'accountant').send({ customerId: cust, date: D(0), amount: 100, reason: 'Quality complaint' }).expect(403);
    await send('post', '/discounts', 'acc').send({ customerId: cust, date: D(0), amount: 100 }).expect(400);
    await send('post', '/discounts', 'acc').send({ customerId: cust, date: D(0), amount: 250, reason: 'Too much' }).expect(400);
    await send('post', '/discounts', 'acc').send({ customerId: cust, date: D(0), amount: 100, reason: 'Quality complaint' }).expect(201);
    expect(await custBal()).toBe(100);
    expect((await get('/discounts', 'acc').expect(200)).body[0]).toMatchObject({ customer: 'Fin Cust', amount: 100, reason: 'Quality complaint' });
    await send('post', '/discounts', 'acc').send({ customerId: cust, date: D(0), amount: 100, reason: 'Again' }).expect(201);
    expect(await custBal()).toBe(0);
  });

  it('closes the year: profit moves to retained earnings, reports stay right', async () => {
    const sales = (await prisma.account.findUniqueOrThrow({ where: { systemKey: 'SALES' } })).id;
    await send('post', '/accounting/vouchers', 'acc').send({ type: 'RECEIPT', date: D(3), narration: 'Cash sale', amount: 9000, cashBankId: cash, accountId: sales }).expect(201);
    const before = (await get('/accounting/reports/profit-loss?from=2026-04-01&to=2027-03-31', 'acc').expect(200)).body;
    const years = (await get('/accounting/years', 'owner').expect(200)).body; const fy = years[0].id;
    await send('post', `/accounting/years/${fy}/close`, 'acc').expect(403);
    const c = (await send('post', `/accounting/years/${fy}/close`, 'owner').expect(201)).body;
    expect(c).toMatchObject({ closed: true }); expect(c.closingVoucher).toMatch(/^CL\//); expect(c.profit).toBe(before.profit);
    await send('post', `/accounting/years/${fy}/close`, 'owner').expect(400);
    const after = (await get('/accounting/reports/profit-loss?from=2026-04-01&to=2027-03-31', 'acc').expect(200)).body;
    expect(after.profit).toBe(before.profit); expect(after.totalIncome).toBe(before.totalIncome);
    const tb = (await get('/accounting/reports/trial-balance?to=2027-03-31', 'acc').expect(200)).body;
    expect(tb.rows.filter((r: { type: string }) => r.type === 'INCOME' || r.type === 'EXPENSE')).toHaveLength(0);
    expect(tb.totalDebit).toBe(tb.totalCredit);
    expect(await bal('RETAINED')).toBe(-before.profit);
    const bs = (await get('/accounting/reports/balance-sheet?to=2027-03-31', 'acc').expect(200)).body;
    expect(bs.difference).toBe(0);
    await send('post', '/accounting/vouchers', 'acc').send({ type: 'RECEIPT', date: D(3), narration: 'late', amount: 10, cashBankId: cash, accountId: sales }).expect(400);
  });

  it('closes an outlet day, flags cash differences, and refuses a second close', async () => {
    const loc = await prisma.location.create({ data: { organizationId: orgId, code: 'FO1', name: 'Fin Outlet', type: 'OUTLET', stateCode: '09', address: 'x' } });
    const oc = await prisma.account.create({ data: { code: '1011', name: 'Outlet cash', groupId: (await prisma.accountGroup.findUniqueOrThrow({ where: { code: '1000' } })).id, isCash: true, locationId: loc.id } });
    await person('om', 'Outlet Manager', '9890000005', { locationId: loc.id });
    await send('post', '/accounting/vouchers', 'acc').send({ type: 'RECEIPT', date: D(0), narration: 'Counter sale', amount: 4000, cashBankId: oc.id, accountId: (await prisma.account.findUniqueOrThrow({ where: { systemKey: 'SALES' } })).id, locationId: loc.id }).expect(400); // year is closed by the previous test
    const f = (await get(`/outlets/closing?date=${D(0)}`, 'om').expect(200)).body;
    expect(f).toMatchObject({ opening: 0, cashIn: 0, expected: 0, closed: null });
    await send('post', '/outlets/closing', 'om').send({ date: D(0), countedCash: 150 }).expect(400); // a difference needs a note
    await send('post', '/outlets/closing', 'om').send({ date: D(0), countedCash: 150, note: 'Tea money' }).expect(201);
    await send('post', '/outlets/closing', 'om').send({ date: D(0), countedCash: 0 }).expect(400);
    await send('post', '/outlets/closing', 'om').send({ date: D(0), countedCash: 0, locationId: orgId }).expect(403);
    expect((await get('/outlets/closings', 'om').expect(200)).body[0]).toMatchObject({ outlet: 'Fin Outlet', difference: 150 });
  });

  it('gives reminder links, a daily summary and profit tables, with access limits', async () => {
    const rem = (await get('/reports/reminders', 'acc').expect(200)).body;
    expect(Array.isArray(rem)).toBe(true);
    const s = (await get('/reports/daily-summary', 'owner').expect(200)).body;
    expect(s).toMatchObject({ invoices: 0, ordersAwaitingApproval: 0 });
    await get('/reports/daily-summary', 'se').expect(403);
    for (const by of ['customer', 'product', 'executive']) expect((await get(`/reports/profit-by?by=${by}`, 'acc').expect(200)).body.rows).toEqual([]);
    await get('/reports/profit-by?by=customer', 'se').expect(403);
    await get('/reports/profit-by?by=bogus', 'acc').expect(400);
  });
});
