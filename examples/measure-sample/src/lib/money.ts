/** Money is integer cents everywhere. */
export type Cents = number;
export const roundCents = (value: number): Cents => Math.round(value + Number.EPSILON);
export const formatCents = (cents: Cents) => `${Math.trunc(cents / 100)}.${String(Math.abs(cents % 100)).padStart(2, "0")}`;
