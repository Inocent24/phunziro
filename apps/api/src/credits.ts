/**
 * Centalis tops up a school's message credits (there is no super-admin screen):
 *   npm run credits -- --school <id or name> --add 500 --note "Paid MK 10,000 on 6 Dec"
 *   npm run credits -- --school <id or name>          (shows the balance and the last top-ups)
 * One credit = one SMS segment or one WhatsApp message. A negative --add corrects a mistake and needs a note.
 */
import { pool } from './db';
import { audit } from './audit';
import { migrate } from './migrate';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

export async function topUp(schoolRef: string, add: number | null, note: string | null) {
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(schoolRef);
  const found = (await pool.query(isUuid ? 'SELECT id, name FROM schools WHERE id=$1' : 'SELECT id, name FROM schools WHERE lower(name)=lower($1)', [schoolRef])).rows;
  if (found.length !== 1) throw new Error(found.length ? 'More than one school has that name. Use the id.' : 'School not found. Use the id or the exact name.');
  const school = found[0];
  if (add !== null) {
    if (!Number.isInteger(add) || add === 0 || Math.abs(add) > 1_000_000) throw new Error('--add must be a whole number other than 0 (up to 1,000,000)');
    if (add < 0 && !note) throw new Error('A negative amount needs a --note saying why');
    await pool.query(`INSERT INTO message_credit_ledger(school_id, amount, reason, note) VALUES ($1,$2,$3,$4)`, [school.id, add, add > 0 ? 'top_up' : 'adjustment', note]);
    await audit(pool, school.id, null, 'credits.add', 'message_credits', school.id, null, { amount: add, note });
  }
  const balance = Number((await pool.query('SELECT COALESCE(SUM(amount),0)::bigint AS n FROM message_credit_ledger WHERE school_id=$1', [school.id])).rows[0].n);
  return { school, balance };
}

if (require.main === module) {
  (async () => {
    const school = arg('school');
    if (!school) throw new Error('Usage: npm run credits -- --school <id or name> [--add <n> --note "..."]');
    const addRaw = arg('add');
    await migrate(pool);
    const { school: s, balance } = await topUp(school, addRaw === undefined ? null : Number(addRaw), arg('note') ?? null);
    const last = (await pool.query(`SELECT amount, reason, note, created_at FROM message_credit_ledger WHERE school_id=$1 AND reason IN ('top_up','adjustment') ORDER BY id DESC LIMIT 5`, [s.id])).rows;
    console.log(`${s.name} (${s.id}): ${balance} message credits`);
    for (const l of last) console.log(`  ${new Date(l.created_at).toISOString().slice(0, 16)}  ${l.amount > 0 ? '+' : ''}${l.amount}  ${l.note ?? ''}`);
  })().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => pool.end());
}
