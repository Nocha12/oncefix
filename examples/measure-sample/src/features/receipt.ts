import { formatCents, type Cents } from "../lib/money";

export interface Order { id: string; total: Cents; placedAt: Date }

export const receiptLine = (order: Order) => `Order ${order.id}: ${formatCents(order.total)}`;
