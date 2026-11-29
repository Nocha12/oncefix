import type { Cents } from "../lib/money";

export interface Line { sku: string; unitPrice: Cents; quantity: number }

export const cartTotal = (lines: Line[]): Cents => lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
