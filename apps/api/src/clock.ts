// Injectable clock. Production uses the real time; tests pin it so results never depend on the time of day.
let fixed: number | null = null;
export const nowMs = () => (fixed ?? Date.now());
export const now = () => new Date(nowMs());
export const setClock = (d: Date | number | null) => { fixed = d === null ? null : new Date(d).getTime(); };
