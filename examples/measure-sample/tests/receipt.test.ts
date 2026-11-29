import { describe, expect, it } from "vitest";
import { receiptLine } from "../src/features/receipt";

describe("receiptLine", () => {
  it("shows the order id and total", () => {
    expect(receiptLine({ id: "A1", total: 1250, placedAt: new Date(0) })).toBe("Order A1: 12.50");
  });
});
