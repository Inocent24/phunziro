// Pure fee maths. All amounts are whole kwacha integers; negative = reduces the bill.
export type FeeItem = { id: string; name: string; amount: number; optional: boolean };
export type Discount = { kind: string; fixed_amount: number | null; percent: number | null; note?: string | null };
export type BillLine = { kind: 'item' | 'optional' | 'discount' | 'arrears'; description: string; amount: number };

const KIND_LABEL: Record<string, string> = { bursary: 'Bursary', sibling: 'Sibling discount', staff: 'Staff discount', other: 'Discount' };

/**
 * compulsory items + the optional items this pupil takes - discounts (+ arrears brought forward, which may be negative = credit).
 * A percent discount is a percent of the COMPULSORY total. Discounts never push the charges below zero.
 */
export function computeBillLines(input: { items: FeeItem[]; takenOptionalIds: Set<string>; discounts: Discount[]; arrears: number }): BillLine[] {
  const lines: BillLine[] = [];
  let compulsory = 0;
  let running = 0;
  for (const it of input.items.filter((i) => !i.optional)) {
    lines.push({ kind: 'item', description: it.name, amount: it.amount });
    compulsory += it.amount;
    running += it.amount;
  }
  for (const it of input.items.filter((i) => i.optional && input.takenOptionalIds.has(i.id))) {
    lines.push({ kind: 'optional', description: it.name, amount: it.amount });
    running += it.amount;
  }
  for (const d of input.discounts) {
    const wanted = d.fixed_amount != null ? d.fixed_amount : Math.floor((compulsory * (d.percent ?? 0)) / 100);
    const amount = Math.min(wanted, running);
    if (amount <= 0) continue;
    running -= amount;
    const label = KIND_LABEL[d.kind] ?? 'Discount';
    const how = d.percent != null ? ` (${d.percent}%)` : '';
    lines.push({ kind: 'discount', description: `${label}${how}${d.note ? `: ${d.note}` : ''}`, amount: -amount });
  }
  if (input.arrears !== 0) lines.push({ kind: 'arrears', description: 'Arrears brought forward', amount: input.arrears });
  return lines;
}
export const sumLines = (lines: { amount: number }[]) => lines.reduce((s, l) => s + l.amount, 0);
