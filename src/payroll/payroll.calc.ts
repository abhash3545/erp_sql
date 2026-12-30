/** Pure salary arithmetic. All money is in paise (whole numbers). Rates are percentages. */
export type Cfg = { pfEmployeeRate: number; pfEmployerRate: number; pfWageCeiling: number; esiEmployeeRate: number; esiEmployerRate: number; esiGrossLimit: number };
export type Structure = { basic: number; hra: number; otherAllowance: number; pfApplicable: boolean; esiApplicable: boolean; professionalTax: number; tdsMonthly: number };

const rupee = (p: number) => Math.round(p / 100) * 100;
const rupeeUp = (p: number) => Math.ceil(Math.round(p * 1e6) / 1e6 / 100) * 100;

export function computeLine(st: Structure, cfg: Cfg, daysInMonth: number, daysPaid: number, extraEarnings: number, advanceWanted: number, advanceBalance: number) {
  if (daysPaid < 0 || daysPaid > daysInMonth) throw new RangeError('Days paid must be between 0 and the days in the month');
  const part = (v: number) => Math.round((v * daysPaid) / daysInMonth);
  const basic = part(st.basic), hra = part(st.hra), otherAllowance = part(st.otherAllowance);
  const gross = basic + hra + otherAllowance + extraEarnings;
  // PF: on basic earned, capped at the wage ceiling, rounded to the nearest rupee.
  const pfWage = st.pfApplicable ? Math.min(basic, cfg.pfWageCeiling) : 0;
  const pfEmployee = rupee((pfWage * cfg.pfEmployeeRate) / 100), pfEmployer = rupee((pfWage * cfg.pfEmployerRate) / 100);
  // ESI: applies when the full monthly gross of the structure is within the limit; contribution rounded up to the next rupee.
  const fullGross = st.basic + st.hra + st.otherAllowance;
  const esiOn = st.esiApplicable && gross > 0 && fullGross <= cfg.esiGrossLimit;
  const esiEmployee = esiOn ? rupeeUp((gross * cfg.esiEmployeeRate) / 100) : 0, esiEmployer = esiOn ? rupeeUp((gross * cfg.esiEmployerRate) / 100) : 0;
  const professionalTax = daysPaid > 0 ? st.professionalTax : 0, tds = daysPaid > 0 ? st.tdsMonthly : 0;
  const fixedCuts = pfEmployee + esiEmployee + professionalTax + tds;
  if (fixedCuts > gross) throw new RangeError('Deductions are more than the pay. Check days paid and the salary structure.');
  const advanceRecovery = Math.max(0, Math.min(advanceWanted, advanceBalance, gross - fixedCuts));
  return { basic, hra, otherAllowance, extraEarnings, gross, pfEmployee, pfEmployer, esiEmployee, esiEmployer, professionalTax, tds, advanceRecovery, net: gross - fixedCuts - advanceRecovery };
}
export type LineResult = ReturnType<typeof computeLine>;
