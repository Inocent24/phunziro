/** Same rule as apps/api/src/phone.ts: Malawi mobile, 0[89]XXXXXXXX or +265/265[89]XXXXXXXX (spaces, dashes, dots, brackets ignored). */
export const MALAWI_PHONE_RE = /^(?:\+?265|0)([89]\d{8})$/;

export const isMalawiPhone = (s: string) => MALAWI_PHONE_RE.test(s.replace(/[\s\-.()]/g, ''));

/** HTML pattern attribute (applied to the raw input): optional spaces, dashes, dots and brackets between digits. */
export const MALAWI_PHONE_PATTERN = '\\s*(?:\\+?[\\s\\-.\\(\\)]*265|\\(?0\\)?)[\\s\\-.\\(\\)]*[89](?:[\\s\\-.\\(\\)]*\\d){8}\\s*';

/** Props for a phone <input>: HTML pattern plus a translated custom validity message. */
export function phoneInputProps(msg: string) {
  return {
    type: 'tel' as const,
    inputMode: 'tel' as const,
    required: true,
    pattern: MALAWI_PHONE_PATTERN,
    title: msg,
    placeholder: '0991 234 567',
    onInvalid: (e: any) => e.target.setCustomValidity(msg),
    onInput: (e: any) => e.target.setCustomValidity(''),
  };
}
