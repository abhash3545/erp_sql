import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { hashPassword } from '../src/auth/password';
import { PrismaService } from '../src/prisma/prisma.service';
import { computeLine, type Cfg, type Structure } from '../src/payroll/payroll.calc';
import { resetRoles } from './reset-roles';
import { truncate } from './db-helpers';

const cfg: Cfg = { pfEmployeeRate: 12, pfEmployerRate: 12, pfWageCeiling: 1500000, esiEmployeeRate: 0.75, esiEmployerRate: 3.25, esiGrossLimit: 2100000 };
const st = (o: Partial<Structure> = {}): Structure => ({ basic: 2000000, hra: 800000, otherAllowance: 200000, pfApplicable: true, esiApplicable: false, professionalTax: 20000, tdsMonthly: 0, ...o });

describe('salary arithmetic', () => {
  it('caps PF at the wage ceiling and gives a full month its full pay', () => {
    const c = computeLine(st(), cfg, 30, 30, 0, 0, 0);
    expect(c.gross).toBe(3000000);
    expect(c.pfEmployee).toBe(180000); expect(c.pfEmployer).toBe(180000); // 12% of 15,000
    expect(c.net).toBe(3000000 - 180000 - 20000);
  });
  it('pays in proportion to days and rounds PF to the nearest rupee', () => {
    const c = computeLine(st({ basic: 1000000, hra: 0, otherAllowance: 0 }), cfg, 31, 20, 0, 0, 0);
    expect(c.basic).toBe(645161); // 10,000 x 20/31
    expect(c.pfEmployee % 100).toBe(0);
  });
  it('applies ESI only under the gross limit and rounds it up to the next rupee', () => {
    const low = computeLine(st({ basic: 1200000, hra: 300000, otherAllowance: 0, pfApplicable: false, esiApplicable: true, professionalTax: 0 }), cfg, 30, 30, 0, 0, 0);
    expect(low.esiEmployee).toBe(Math.ceil(1500000 * 0.0075 / 100) * 100); // 112.5 -> 113
    expect(low.esiEmployer).toBe(Math.ceil(1500000 * 0.0325 / 100) * 100); // 487.5 -> 488
    const high = computeLine(st({ esiApplicable: true }), cfg, 30, 30, 0, 0, 0); // 30,000 gross is over 21,000
    expect(high.esiEmployee).toBe(0);
  });
  it('recovers an advance only up to what is owed and what the pay can bear', () => {
    expect(computeLine(st(), cfg, 30, 30, 0, 500000, 300000).advanceRecovery).toBe(300000);
    expect(computeLine(st({ basic: 100000, hra: 0, otherAllowance: 0, pfApplicable: false, professionalTax: 20000 }), cfg, 30, 30, 0, 500000, 500000).net).toBe(0);
  });
  it('adds overtime and bonus to gross and refuses deductions larger than pay', () => {
    expect(computeLine(st(), cfg, 30, 30, 250000, 0, 0).gross).toBe(3250000);
    expect(() => computeLine(st({ tdsMonthly: 9000000 }), cfg, 30, 30, 0, 0, 0)).toThrow(RangeError);
    expect(() => computeLine(st(), cfg, 30, 31, 0, 0, 0)).toThrow(RangeError);
  });
  it('gives nothing, and takes no fixed deductions, for zero days', () => {
    const c = computeLine(st(), cfg, 30, 0, 0, 0, 0);
    expect(c).toMatchObject({ gross: 0, net: 0, professionalTax: 0, tds: 0 });
  });
});

describe('payroll', () => {
  let app: INestApplication; let prisma: PrismaService; let orgId: string; let e1: string, e2: string, e3: string, bank: string, cash: string;
  const cookies: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const get = (url: string, who: string) => http().get(`/api/v1${url}`).set('Cookie', cookies[who]);
  const send = (m: 'post' | 'put' | 'patch' | 'delete', url: string, who: string) => http()[m](`/api/v1${url}`).set('X-Requested-With', 'akela').set('Cookie', cookies[who]);
  const month = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 7);
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const person = async (key: string, roleName: string, mobile: string, extra: object = {}) => {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    const e = await prisma.employee.create({ data: { organizationId: orgId, code: key, name: `Person ${key}`, mobile, ...extra, user: { create: { roleId: role.id, passwordHash: await hashPassword('password-for-tests'), mustChangePassword: false } } } });
    const res = await http().post('/api/v1/auth/login').set('X-Requested-With', 'akela').send({ identifier: mobile, password: 'password-for-tests' }).expect(204);
    cookies[key] = String(res.headers['set-cookie'][0]).split(';')[0];
    return e.id;
  };
  const bal = async (key: string) => { const a = await prisma.account.findUniqueOrThrow({ where: { systemKey: key } }); const r = await prisma.journalLine.aggregate({ where: { accountId: a.id }, _sum: { debit: true, credit: true } }); return Math.round((Number(r._sum.debit ?? 0) - Number(r._sum.credit ?? 0)) * 100) / 100; };
  const sal = (o: object = {}) => ({ effectiveFrom: `${month}-01`, basic: 20000, hra: 8000, otherAllowance: 2000, pfApplicable: true, esiApplicable: false, professionalTax: 200, tdsMonthly: 0, ...o });

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication(); configureApp(app); await app.init();
    prisma = app.get(PrismaService); await resetRoles(prisma);
    await truncate(prisma, 'journal_lines, journal_entries, number_series, financial_years');
    await truncate(prisma, 'salary_structures, payroll_runs, payroll_lines, payroll_settings, employee_advances').catch(() => undefined);
    orgId = (await prisma.organization.create({ data: { code: 'PAY', name: 'Pay Co', stateCode: '09', gstin: '09AAAAA0000A1Z5', address: 'x' } })).id;
    await prisma.financialYear.create({ data: { organizationId: orgId, label: '2026-27', startDate: new Date('2026-04-01'), endDate: new Date('2027-03-31') } });
    bank = (await prisma.account.findUniqueOrThrow({ where: { systemKey: 'BANK' } })).id; cash = (await prisma.account.findUniqueOrThrow({ where: { systemKey: 'CASH' } })).id;
    await person('owner', 'Owner', '9850000001'); await person('acc', 'Accounts Manager', '9850000002'); await person('accountant', 'Accountant', '9850000003'); await person('se', 'Sales Executive', '9850000004');
    e1 = await person('w1', 'Warehouse Manager', '9850000005'); e2 = await person('w2', 'Outlet Manager', '9850000006');
    e3 = (await prisma.employee.create({ data: { organizationId: orgId, code: 'nosal', name: 'No Salary', mobile: '9850000007' } })).id;
  });
  afterAll(async () => { await app.close(); }, 30000);

  it('keeps payroll away from people who have no rights to it', async () => {
    await get('/payroll/salaries', 'se').expect(403);
    await send('put', `/payroll/salaries/${e1}`, 'se').send(sal()).expect(403);
    await get('/payroll/salaries', 'accountant').expect(200);
  });

  it('sets salaries with validation, and adds a new row instead of overwriting', async () => {
    await send('put', `/payroll/salaries/${e1}`, 'accountant').send(sal({ pan: 'BAD' })).expect(400);
    await send('put', `/payroll/salaries/${e1}`, 'accountant').send(sal({ basic: 0 })).expect(400);
    await send('put', `/payroll/salaries/${e1}`, 'accountant').send(sal({ uan: '100200300400', bankAccount: '123456789012', ifsc: 'HDFC0001234' })).expect(200);
    await send('put', `/payroll/salaries/${e1}`, 'accountant').send(sal()).expect(409); // same start date
    await send('put', `/payroll/salaries/${e2}`, 'accountant').send(sal({ basic: 10000, hra: 3000, otherAllowance: 0, esiApplicable: true, professionalTax: 0 })).expect(200);
    const list = (await get('/payroll/salaries', 'acc').expect(200)).body;
    expect(list.find((x: { id: string }) => x.id === e1)).toMatchObject({ gross: 30000, status: 'Set' });
    expect(list.find((x: { id: string }) => x.id === e3).status).toBe('No salary yet');
    await prisma.$executeRaw`UPDATE salary_structures SET basic = 1`.then(() => { throw new Error('should be append only'); }, () => undefined);
  });

  it('records an advance through the ledger', async () => {
    await send('post', '/payroll/advances', 'accountant').send({ employeeId: e2, date: today, amount: 5000, monthlyRecovery: 2000, mode: 'Cash', cashBankId: bank }).expect(400);
    await send('post', '/payroll/advances', 'accountant').send({ employeeId: e2, date: today, amount: 5000, monthlyRecovery: 2000, mode: 'Cash', cashBankId: cash }).expect(201);
    expect(await bal('EMP_ADV')).toBe(5000);
    expect((await get('/payroll/advances', 'acc')).body[0]).toMatchObject({ balance: 5000, monthlyRecovery: 2000 });
  });

  let run = '';
  it('prepares a draft run and lists who was skipped', async () => {
    await send('post', '/payroll/runs', 'se').send({ month }).expect(403);
    await send('post', '/payroll/runs', 'accountant').send({ month: '2099-01' }).expect(400);
    const r = await send('post', '/payroll/runs', 'accountant').send({ month }).expect(201);
    run = r.body.id; expect(r.body.skipped).toContain('No Salary');
    await send('post', '/payroll/runs', 'accountant').send({ month }).expect(409);
    const d = (await get(`/payroll/runs/${run}`, 'acc').expect(200)).body;
    expect(d.lines).toHaveLength(2);
    const l1 = d.lines.find((l: { code: string }) => l.code === 'w1'), l2 = d.lines.find((l: { code: string }) => l.code === 'w2');
    expect(l1).toMatchObject({ gross: 30000, pfEmployee: 1800, pfEmployer: 1800, professionalTax: 200, net: 28000 });
    expect(l2).toMatchObject({ gross: 13000, esiEmployee: 98, esiEmployer: 423, advanceRecovery: 2000 }); // 97.5 up to 98, 422.5 up to 423
  });

  it('lets the draft be edited, and recalculates', async () => {
    const d = (await get(`/payroll/runs/${run}`, 'acc')).body; const l1 = d.lines.find((l: { code: string }) => l.code === 'w1');
    await send('patch', `/payroll/runs/${run}/lines/${l1.id}`, 'accountant').send({ daysPaid: 40 }).expect(400);
    await send('patch', `/payroll/runs/${run}/lines/${l1.id}`, 'accountant').send({ extraEarnings: 2000 }).expect(200);
    const after = (await get(`/payroll/runs/${run}`, 'acc')).body.lines.find((l: { code: string }) => l.code === 'w1');
    expect(after.gross).toBe(32000); expect(after.net).toBe(32000 - 1800 - 200);
  });

  it('posts balanced entries, and then nothing can be changed', async () => {
    await send('post', `/payroll/runs/${run}/post`, 'accountant').expect(403); // preparing is not approving
    const posted = (await send('post', `/payroll/runs/${run}/post`, 'acc').expect(201)).body;
    const d = (await get(`/payroll/runs/${run}`, 'acc')).body; const t = d.totals;
    expect(posted.net).toBe(t.net);
    expect(await bal('SALARY_EXP')).toBe(t.gross); expect(await bal('STAT_EXP')).toBe(t.pfEmployer + t.esiEmployer);
    expect(await bal('SALARY_PAY')).toBe(-t.net); expect(await bal('PF_PAY')).toBe(-(t.pfEmployee + t.pfEmployer));
    expect(await bal('ESI_PAY')).toBe(-(t.esiEmployee + t.esiEmployer)); expect(await bal('PT_PAY')).toBe(-200);
    expect(await bal('EMP_ADV')).toBe(5000 - 2000);
    const l = d.lines[0];
    await send('patch', `/payroll/runs/${run}/lines/${l.id}`, 'acc').send({ extraEarnings: 1 }).expect(400);
    await send('delete', `/payroll/runs/${run}`, 'acc').expect(400);
    await send('post', `/payroll/runs/${run}/post`, 'acc').expect(400);
    await expect(prisma.$executeRaw`UPDATE payroll_lines SET net = 1 WHERE run_id = ${run}`).rejects.toThrow();
    expect((await get('/payroll/advances', 'acc')).body[0].balance).toBe(3000);
  });

  it('pays the salary and shows what is owed to the authorities', async () => {
    await send('post', `/payroll/runs/${run}/pay`, 'acc').send({ date: today, mode: 'Cash', cashBankId: bank }).expect(400);
    await send('post', `/payroll/runs/${run}/pay`, 'acc').send({ date: today, mode: 'Bank transfer', cashBankId: bank }).expect(201);
    await send('post', `/payroll/runs/${run}/pay`, 'acc').send({ date: today, mode: 'Bank transfer', cashBankId: bank }).expect(400);
    expect(await bal('SALARY_PAY')).toBe(0);
    const dues = (await get('/payroll/dues', 'acc').expect(200)).body;
    expect(dues.find((x: { id: string }) => x.id === 'PF_PAY').owed).toBe(1800 + 1800 + 1200 + 1200);
    expect(dues.find((x: { id: string }) => x.id === 'PT_PAY').owed).toBe(200);
    expect((await get('/payroll/runs', 'acc')).body[0].status).toBe('PAID');
  });

  it('produces a payslip PDF', async () => {
    const emp = await prisma.employee.findFirstOrThrow({ where: { code: 'w1', organizationId: orgId } });
    const r = await get(`/payroll/runs/${run}/payslip/${emp.id}`, 'acc').expect(200);
    expect(r.headers['content-type']).toMatch(/pdf/); expect(r.body.length).toBeGreaterThan(500);
  });

  it('keeps the books balanced and shows salaries in profit and loss', async () => {
    const bs = (await get(`/accounting/reports/balance-sheet?to=${today}`, 'owner').expect(200)).body;
    expect(bs.difference).toBe(0);
    const pl = (await get(`/accounting/reports/profit-loss?from=${month}-01&to=${today}`, 'owner').expect(200)).body;
    expect(pl.expense.find((x: { code: string }) => x.code === '6100').amount).toBe(32000 + 13000);
    expect(pl.expense.find((x: { code: string }) => x.code === '6150').amount).toBeGreaterThan(0);
  });

  it('cancels a posted payroll by reversing both entries', async () => {
    await send('post', `/payroll/runs/${run}/cancel`, 'accountant').send({ reason: 'Wrong month' }).expect(403);
    await send('post', `/payroll/runs/${run}/cancel`, 'acc').send({ reason: 'no' }).expect(400);
    await send('post', `/payroll/runs/${run}/cancel`, 'acc').send({ reason: 'Wrong attendance' }).expect(201);
    for (const k of ['SALARY_EXP', 'STAT_EXP', 'SALARY_PAY', 'PF_PAY', 'ESI_PAY', 'PT_PAY']) expect(await bal(k)).toBe(0);
    expect(await bal('EMP_ADV')).toBe(5000); // the recovery came back
    expect((await get('/payroll/advances', 'acc')).body[0].balance).toBe(5000);
    await send('post', '/payroll/runs', 'accountant').send({ month }).expect(201); // the month can be run again
  });

  it('lets only an approver change the statutory rates', async () => {
    await send('put', '/payroll/settings', 'accountant').send({ pfEmployeeRate: 12, pfEmployerRate: 12, pfWageCeiling: 15000, esiEmployeeRate: 0.75, esiEmployerRate: 3.25, esiGrossLimit: 21000 }).expect(403);
    await send('put', '/payroll/settings', 'acc').send({ pfEmployeeRate: 12, pfEmployerRate: 12, pfWageCeiling: 15000, esiEmployeeRate: 0.75, esiEmployerRate: 3.25, esiGrossLimit: 21000 }).expect(200);
    expect((await get('/payroll/settings', 'acc')).body.pfWageCeiling).toBe(15000);
  });
});
