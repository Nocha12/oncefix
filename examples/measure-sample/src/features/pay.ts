import type { Cents } from "../lib/money";

export interface Gateway { charge(orderId: string, amount: Cents): Promise<{ id: string }> }

export async function pay(gateway: Gateway, orderId: string, amount: Cents) {
  try {
    return await gateway.charge(orderId, amount);
  } catch (error) {
    throw error;
  }
}
