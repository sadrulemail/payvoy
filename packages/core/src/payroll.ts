import { roundCents } from './currencies.js';

/** Something added to the salary of one pay run: a bonus, overtime, expenses. */
export interface PayExtra {
  label: string;
  amount: number;
}
/** Something withheld every time, as a share of gross pay or a fixed amount. */
export interface DeductionRule {
  label: string;
  percent: number | null;
  amount: number | null;
}
export interface PayslipLine {
  label: string;
  amount: number;
}
export interface Payslip {
  base: number;
  extras: PayslipLine[];
  gross: number;
  deductions: PayslipLine[];
  net: number;
}

/** Works out net pay. Payvoy applies the deductions it is given; it does not know tax law. */
export function makePayslip(
  base: number,
  extras: readonly PayExtra[],
  rules: readonly DeductionRule[],
): Payslip {
  const gross = base + extras.reduce((sum, extra) => sum + extra.amount, 0);
  const deductions = rules.map((rule) => ({
    label: rule.percent === null ? rule.label : `${rule.label} (${rule.percent}%)`,
    amount: rule.percent === null ? (rule.amount ?? 0) : roundCents((gross * rule.percent) / 100),
  }));
  const withheld = deductions.reduce((sum, entry) => sum + entry.amount, 0);
  return { base, extras: [...extras], gross, deductions, net: Math.max(gross - withheld, 0) };
}
