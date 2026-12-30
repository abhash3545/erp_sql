import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { type Mark, summarise } from './attendance.logic';
import { dateOrBlank as d } from '../common/util';

const dt = (s: string) => new Date(`${s}T00:00:00Z`);

@Injectable()
export class AttendanceService {
  constructor(private readonly prisma: PrismaService) {}
  async setup(orgId: string) {
    const s = (await this.prisma.payrollSettings.findUnique({ where: { organizationId: orgId } })) ?? (await this.prisma.payrollSettings.create({ data: { organizationId: orgId } }));
    const hs = await this.prisma.holiday.findMany({ where: { organizationId: orgId } });
    return { weeklyOff: s.weeklyOff, holidays: new Set(hs.map((h) => d(h.holidayDate))) };
  }

  /** One row per employee for the month. Payroll uses `payable` when attendance has been marked. */
  async monthSummary(orgId: string, m: string, employeeIds?: string[]) {
    const { weeklyOff, holidays } = await this.setup(orgId);
    const first = dt(`${m}-01`); const last = dt(`${m}-${String(new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate())}`);
    const emps = await this.prisma.employee.findMany({ where: { organizationId: orgId, ...(employeeIds ? { id: { in: employeeIds } } : { status: { not: 'LEFT' } }), OR: [{ joiningDate: null }, { joiningDate: { lte: last } }] }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, joiningDate: true, exitDate: true } });
    const marks = await this.prisma.attendance.findMany({ where: { workDate: { gte: first, lte: last }, employeeId: { in: emps.map((e) => e.id) } } });
    return emps.map((e) => {
      const mine = new Map(marks.filter((x) => x.employeeId === e.id).map((x) => [d(x.workDate), x.status as Mark]));
      const fromDay = e.joiningDate && d(e.joiningDate).slice(0, 7) === m ? Number(d(e.joiningDate).slice(8)) : 1;
      return { employee: e, ...summarise(m, mine, weeklyOff, holidays, fromDay) };
    });
  }

}
