import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { hashPassword } from '../src/auth/password';
import { summarise } from '../src/hr/attendance.logic';
import { PrismaService } from '../src/prisma/prisma.service';
import { resetRoles } from './reset-roles';

const iso = (offset: number) => new Date(Date.now() + 5.5 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const nextMonday = () => { for (let i = 1; i < 14; i++) { const x = iso(i); if (new Date(`${x}T00:00:00Z`).getUTCDay() === 1) return i; } return 1; };

describe('attendance rules', () => {
  it('pays weekly offs and holidays, deducts absence, unpaid leave and half days, and counts unmarked days', () => {
    // October 2026 starts on a Thursday; Sundays are the 4th, 11th, 18th, 25th.
    const marks = new Map<string, 'P' | 'A' | 'HD' | 'L' | 'LWP'>([['2026-10-01', 'P'], ['2026-10-02', 'A'], ['2026-10-05', 'HD'], ['2026-10-06', 'LWP'], ['2026-10-07', 'L']]);
    const s = summarise('2026-10', marks, 0, new Set(['2026-10-02']), 1);
    expect(s).toMatchObject({ present: 1, absent: 1, halfDay: 1, paidLeave: 1, unpaidLeave: 1, weeklyOff: 4, marked: 5 });
    expect(s.holidays).toBe(0); // the 2nd was marked, so the mark wins
    expect(s.payable).toBe(31 - 1 - 1 - 0.5);
    expect(s.unmarked).toBe(31 - 5 - 4);
  });
  it('does not pay days before joining', () => {
    const s = summarise('2026-10', new Map([['2026-10-20', 'P']]), 0, new Set(), 20);
    expect(s.payable).toBe(12);
  });
});

describe('leave, attendance and payroll days', () => {
  let app: INestApplication; let prisma: PrismaService; let orgId: string;
  const ids: Record<string, string> = {}; const cookies: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const get = (url: string, who: string) => http().get(`/api/v1${url}`).set('Cookie', cookies[who]);
  const send = (m: 'put' | 'patch' | 'post' | 'delete', url: string, who: string) => http()[m](`/api/v1${url}`).set('X-Requested-With', 'akela').set('Cookie', cookies[who]);
  const person = async (key: string, roleName: string, mobile: string, extra: object = {}) => {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    const e = await prisma.employee.create({ data: { organizationId: orgId, code: key.toUpperCase(), name: `Person ${key}`, mobile, ...extra, user: { create: { roleId: role.id, passwordHash: await hashPassword('password-for-tests'), mustChangePassword: false } } } });
    const res = await http().post('/api/v1/auth/login').set('X-Requested-With', 'akela').send({ identifier: mobile, password: 'password-for-tests' }).expect(204);
    cookies[key] = String(res.headers['set-cookie'][0]).split(';')[0]; ids[key] = e.id;
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication(); configureApp(app); await app.init();
    prisma = app.get(PrismaService); await resetRoles(prisma);
    orgId = (await prisma.organization.create({ data: { code: 'ATT', name: 'Att Co', stateCode: '09', address: 'x' } })).id;
    await prisma.financialYear.create({ data: { organizationId: orgId, label: '2026-27', startDate: new Date('2026-04-01'), endDate: new Date('2027-03-31') } });
    await person('owner', 'Owner', '9880000001'); await person('boss', 'Sales Head', '9880000002'); await person('acct', 'Accountant', '9880000004');
    await person('se', 'Sales Executive', '9880000003', { reportingManagerId: ids.boss });
    await person('se2', 'Sales Executive', '9880000005');
  });
  afterAll(async () => { await app.close(); }, 30000);

  it('starts with standard leave types and shows balances', async () => {
    const types = (await get('/leave/types', 'se').expect(200)).body;
    expect(types.map((t: { code: string }) => t.code)).toEqual(['CL', 'EL', 'LWP', 'SL']);
    const bal = (await get(`/leave/balances?year=${iso(nextMonday()).slice(0, 4)}`, 'se').expect(200)).body;
    expect(bal.find((b: { code: string }) => b.code === 'CL')).toMatchObject({ entitled: 12, used: 0, remaining: 12 });
    await get(`/leave/balances?employeeId=${ids.se}`, 'se2').expect(403);
  });

  it('checks a leave request before it is accepted', async () => {
    const cl = (await get('/leave/types', 'se')).body.find((t: { code: string }) => t.code === 'CL').id;
    const body = (o: object = {}) => ({ leaveTypeId: cl, fromDate: iso(nextMonday()), toDate: iso(nextMonday() + 1), reason: 'Family function', ...o });
    await send('post', '/leave/requests', 'se').send(body({ toDate: iso(nextMonday() - 1) })).expect(400); // ends before it starts
    await send('post', '/leave/requests', 'se').send(body({ fromDate: iso(-60), toDate: iso(-59) })).expect(400); // too far back
    await send('post', '/leave/requests', 'se').send(body({ halfDay: true })).expect(400); // half day over two dates
    await send('post', '/leave/requests', 'se').send(body({ fromDate: iso(nextMonday() + 6), toDate: iso(nextMonday() + 6) })).expect(400); // that is a Sunday: nothing to take
    const ok = await send('post', '/leave/requests', 'se').send(body()).expect(201);
    expect(ok.body.days).toBe(2);
    await send('post', '/leave/requests', 'se').send(body({ toDate: iso(nextMonday()) })).expect(400); // overlaps
    await send('post', '/leave/requests', 'se').send(body({ fromDate: iso(nextMonday() + 14), toDate: iso(nextMonday() + 34) })).expect(400); // 18 working days, more than the balance
    expect((await get(`/leave/balances?year=${iso(nextMonday()).slice(0, 4)}`, 'se')).body.find((b: { code: string }) => b.code === 'CL')).toMatchObject({ pending: 2, remaining: 10 });
  });

  it('lets only the reporting manager or an approver decide, and writes attendance when approved', async () => {
    const reqs = (await get('/leave/requests', 'se').expect(200)).body; const id = reqs[0].id;
    await send('post', `/leave/requests/${id}/decide`, 'se').send({ decision: 'APPROVED' }).expect(403); // own
    await send('post', `/leave/requests/${id}/decide`, 'se2').send({ decision: 'APPROVED' }).expect(403); // not the manager
    await send('post', `/leave/requests/${id}/decide`, 'boss').send({ decision: 'REJECTED' }).expect(400); // reason needed
    expect((await get('/leave/requests?scope=team', 'boss')).body).toHaveLength(1);
    expect((await get('/leave/requests?scope=team', 'se2')).body).toHaveLength(0);
    await send('post', `/leave/requests/${id}/decide`, 'boss').send({ decision: 'APPROVED' }).expect(201);
    await send('post', `/leave/requests/${id}/decide`, 'boss').send({ decision: 'APPROVED' }).expect(400); // already decided
    expect(await prisma.attendance.count({ where: { employeeId: ids.se, status: 'L' } })).toBe(2);
    expect((await get(`/leave/balances?year=${iso(nextMonday()).slice(0, 4)}`, 'se')).body.find((b: { code: string }) => b.code === 'CL')).toMatchObject({ used: 2, pending: 0, remaining: 10 });
    // a future approved leave can be cancelled, which removes its attendance rows
    await send('post', `/leave/requests/${id}/cancel`, 'se').expect(201);
    expect(await prisma.attendance.count({ where: { employeeId: ids.se } })).toBe(0);
    expect((await get(`/leave/balances?year=${iso(nextMonday()).slice(0, 4)}`, 'se')).body.find((b: { code: string }) => b.code === 'CL').used).toBe(0);
  });

  it('marks attendance in bulk, refuses future dates and protects leave', async () => {
    const day = iso(-1);
    await send('put', '/attendance', 'se').send({ date: day, entries: [{ employeeId: ids.se, status: 'P' }] }).expect(403);
    await send('put', '/attendance', 'acct').send({ date: iso(2), entries: [{ employeeId: ids.se, status: 'P' }] }).expect(400);
    await send('put', '/attendance', 'acct').send({ date: day, entries: [{ employeeId: ids.se, status: 'P' }, { employeeId: ids.se2, status: 'A' }] }).expect(200);
    const sheet = (await get(`/attendance?date=${day}`, 'acct').expect(200)).body;
    expect(sheet.rows.find((r: { employeeId: string }) => r.employeeId === ids.se2).status).toBe('A');
    await send('put', '/attendance', 'acct').send({ date: day, entries: [{ employeeId: ids.se2, status: null }] }).expect(200);
    expect((await get(`/attendance?date=${day}`, 'acct')).body.rows.find((r: { employeeId: string }) => r.employeeId === ids.se2).status).toBe('');
    await get(`/attendance?date=${day}`, 'se').expect(403);
  });

  it('uses attendance for payroll days, and asks for missing marks', async () => {
    const sal = { effectiveFrom: '2026-01-01', basic: 20000, hra: 8000, otherAllowance: 2000, pfApplicable: true, esiApplicable: false, professionalTax: 0, tdsMonthly: 0 };
    await send('put', `/payroll/salaries/${ids.se}`, 'owner').send(sal).expect(200);
    await send('put', `/payroll/salaries/${ids.se2}`, 'owner').send(sal).expect(200);
    // October 2026: se is marked for every day except Sundays, with 2 absences and 1 half day; se2 has no attendance at all.
    const rows: { employeeId: string; workDate: Date; status: string }[] = [];
    for (let d = 1; d <= 31; d++) {
      const x = `2026-10-${String(d).padStart(2, '0')}`; if (new Date(`${x}T00:00:00Z`).getUTCDay() === 0) continue;
      rows.push({ employeeId: ids.se, workDate: new Date(x), status: d === 6 || d === 7 ? 'A' : d === 8 ? 'HD' : 'P' });
    }
    // leave one working day unmarked
    const unmarked = rows.pop()!; await prisma.attendance.createMany({ data: rows });
    const sum = (await get('/attendance/summary?month=2026-10', 'acct').expect(200)).body.find((r: { id: string }) => r.id === ids.se);
    expect(sum).toMatchObject({ absent: 2, halfDay: 1, weeklyOff: 4, unmarked: 1 });
    const blocked = await send('post', '/payroll/runs', 'owner').send({ month: '2026-10' }).expect(400);
    expect(blocked.body.message).toContain('Person se');
    const ok = await send('post', '/payroll/runs', 'owner').send({ month: '2026-10', allowUnmarked: true }).expect(201);
    const run = (await get(`/payroll/runs/${ok.body.id}`, 'owner').expect(200)).body;
    const line = (e: string) => run.lines.find((l: { employeeId: string }) => l.employeeId === e);
    expect(line(ids.se).daysPaid).toBe(31 - 2 - 0.5); // the unmarked day was treated as present
    expect(line(ids.se2).daysPaid).toBe(31); // nothing marked: whole month
    expect(unmarked.status).toBe('P');
    // once posted, attendance for that month is locked
    await send('post', `/payroll/runs/${ok.body.id}/post`, 'owner').expect(201);
    await prisma.attendance.count();
    // (marking needs a past date inside the month; october is past)
    await send('put', '/attendance', 'acct').send({ date: '2026-10-09', entries: [{ employeeId: ids.se, status: 'A' }] }).expect(400);
  });

  it('keeps holidays unpaid-free and lets the weekly off day be changed', async () => {
    await send('post', '/holidays', 'se').send({ date: '2026-11-09', name: 'X' }).expect(403);
    const h = await send('post', '/holidays', 'acct').send({ date: '2026-11-09', name: 'Diwali' }).expect(201);
    await send('post', '/holidays', 'acct').send({ date: '2026-11-09', name: 'Again' }).expect(400);
    expect((await get('/holidays', 'se').expect(200)).body).toHaveLength(1);
    await send('delete', `/holidays/${h.body.id}`, 'acct').expect(204);
    await send('put', '/payroll/settings', 'owner').send({ pfEmployeeRate: 12, pfEmployerRate: 12, pfWageCeiling: 15000, esiEmployeeRate: 0.75, esiEmployerRate: 3.25, esiGrossLimit: 21000, weeklyOff: 6 }).expect(200);
    expect((await get('/payroll/settings', 'owner')).body.weeklyOff).toBe(6);
  });
});
