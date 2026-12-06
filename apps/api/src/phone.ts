import { z } from 'zod';

export const MALAWI_PHONE_MSG = 'Enter a valid Malawi number, e.g. 0991 234 567';

/**
 * Malawi mobile number: strip spaces, dashes, dots and parentheses, then accept
 * 0 + 9 digits (first of the 9 is 8 or 9), or +265 / 265 + the same 9 digits.
 * Returns the local form 0XXXXXXXXX, or null when the number is not valid.
 */
export function normMalawiPhone(input: string): string | null {
  const s = input.replace(/[\s\-.()]/g, '');
  const m = /^(?:\+?265|0)([89]\d{8})$/.exec(s);
  return m ? `0${m[1]}` : null;
}

/** zod schema: trims, validates and normalises to 0XXXXXXXXX. */
export const malawiPhone = z.string()
  .transform((s, ctx) => {
    const n = normMalawiPhone(s);
    if (!n) ctx.addIssue({ code: z.ZodIssueCode.custom, message: MALAWI_PHONE_MSG });
    return n ?? z.NEVER;
  });
