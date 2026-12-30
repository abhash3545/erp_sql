/** Small helpers shared by the controllers. */
export const NONE = '00000000-0000-0000-0000-000000000000';
export const r2 = (n: number) => Math.round(n * 100) / 100;
export const r3 = (n: number) => Math.round(n * 1000) / 1000;
/** A date as YYYY-MM-DD, or an empty string when there is none. */
export const dateOrBlank = (v: Date | null) => (v ? v.toISOString().slice(0, 10) : '');
