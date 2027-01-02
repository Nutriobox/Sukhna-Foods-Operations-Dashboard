import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import fs from 'node:fs';
const sql = fs.readFileSync(process.argv[2], 'utf8');
let db;
try { db = new PGlite({ extensions: { pgcrypto } }); await db.exec(sql); }
catch (e) { console.log('SCHEMA FAILED:', e.message); process.exit(1); }
const v = await db.query('select version()'); console.log(v.rows[0].version.slice(0, 40));
const t = await db.query("select count(*)::int n from information_schema.tables where table_schema='public'");
const g = await db.query("select count(*)::int n from pg_trigger where not tgisinternal");
console.log('tables:', t.rows[0].n, 'triggers:', g.rows[0].n);
const ok = async (name, q) => { try { await db.exec(q); console.log('PASS (allowed)  ', name); } catch (e) { console.log('FAIL (should be allowed)', name, '->', e.message); process.exitCode = 1; } };
const no = async (name, q) => { try { await db.exec(q); console.log('FAIL (should be refused)', name); process.exitCode = 1; } catch (e) { console.log('PASS (refused)  ', name, '->', e.message.slice(0, 70)); } };
const U = n => `'00000000-0000-0000-0000-0000000000${String(n).padStart(2,'0')}'`;
await ok('seed site, users, template', `
 insert into sites (id, code, name, lat, lon, radius_m) values (${U(1)}, 'TEST-SITE-01', 'Test site', 28.6, 77.2, 200);
 insert into users (id, full_name, email) values (${U(2)}, 'Test Executor One', 'exec@test.invalid'), (${U(3)}, 'Test Supervisor One', 'sup@test.invalid');
 insert into users (id, full_name, is_agent) values (${U(4)}, 'Agent 2', true), (${U(5)}, 'Agent 3', true);
 insert into templates (id, code, title) values (${U(10)}, 'tpl-shift-round-sample', 'Shift round check (SAMPLE)');
 insert into template_versions (id, template_id, version, definition) values (${U(11)}, ${U(10)}, 1, '{"sections":[]}');`);
await no('run on a draft version', `insert into runs (id, template_version_id, site_id, slot_start, slot_end) values (${U(20)}, ${U(11)}, ${U(1)}, '2027-01-04 13:00+05:30', '2027-01-04 14:00+05:30')`);
await ok('edit a draft, then publish it', `update template_versions set definition = '{"sections":[{"section_id":"s1"}]}' where id = ${U(11)};
 update template_versions set status='published', published_at=now(), checksum='abc' where id = ${U(11)};`);
await no('edit a published version', `update template_versions set definition = '{"sections":[]}' where id = ${U(11)}`);
await no('delete a published version', `delete from template_versions where id = ${U(11)}`);
await no('second published version of one template', `insert into template_versions (template_id, version, status, definition, published_at, checksum) values (${U(10)}, 2, 'published', '{}', now(), 'x')`);
await ok('run on the published version + an answer', `
 insert into runs (id, template_version_id, site_id, slot_start, slot_end, executor_id) values (${U(20)}, ${U(11)}, ${U(1)}, '2027-01-04 13:00+05:30', '2027-01-04 14:00+05:30', ${U(2)});
 insert into answers (id, run_id, question_id, status, value) values (${U(30)}, ${U(20)}, 'q03', 'answered', '"yes"');`);
await no('answered without a value', `insert into answers (id, run_id, question_id, status) values (${U(31)}, ${U(20)}, 'q05', 'answered')`);
await no('missing_evidence with a value', `insert into answers (id, run_id, question_id, status, value) values (${U(31)}, ${U(20)}, 'q05', 'missing_evidence', '"yes"')`);
await no('two answers for one question', `insert into answers (id, run_id, question_id, status, value) values (${U(32)}, ${U(20)}, 'q03', 'answered', '"no"')`);
await no('photo without hash and file', `insert into evidence (id, site_id, kind, captured_at) values (${U(40)}, ${U(1)}, 'photo', now())`);
await ok('submit the run', `update runs set status='submitted', submitted_at=now() where id = ${U(20)}`);
await no('change an answer after submit', `update answers set value = '"no"' where id = ${U(30)}`);
await no('executor verifies own run', `insert into verifications (run_id, level, run_rev, verifier_id, verifier_kind, result, report) values (${U(20)}, 1, 1, ${U(2)}, 'person', 'passed', '{}')`);
await ok('first verification by Agent 2', `insert into verifications (run_id, level, run_rev, verifier_id, verifier_kind, result, report) values (${U(20)}, 1, 1, ${U(4)}, 'agent', 'passed', '{}')`);
await no('second verification by the same verifier', `insert into verifications (run_id, level, run_rev, verifier_id, verifier_kind, result, report) values (${U(20)}, 2, 1, ${U(4)}, 'agent', 'verified', '{}')`);
await ok('second verification by Agent 3', `insert into verifications (run_id, level, run_rev, verifier_id, verifier_kind, result, report) values (${U(20)}, 2, 1, ${U(5)}, 'agent', 'verified', '{}')`);
await ok('return the run, correct the answer', `update runs set status='returned' where id = ${U(20)}; update answers set value = '"no"', rev = rev + 1 where id = ${U(30)};`);
await ok('write an audit line', `insert into audit_log (actor_id, actor_kind, action, entity, entity_id) values (${U(2)}, 'person', 'run.submit', 'run', ${U(20)})`);
await no('edit the audit log', `update audit_log set action = 'x'`);
await no('delete from the audit log', `delete from audit_log`);
await no('duplicate run for one schedule slot', `
 insert into schedules (id, template_id, name, frequency, start_date) values (${U(50)}, ${U(10)}, 'test', 'daily', '2027-01-01');
 insert into runs (id, schedule_id, template_version_id, site_id, slot_start, slot_end) values (${U(21)}, ${U(50)}, ${U(11)}, ${U(1)}, '2027-01-05 13:00+05:30', '2027-01-05 14:00+05:30');
 insert into runs (id, schedule_id, template_version_id, site_id, slot_start, slot_end) values (${U(22)}, ${U(50)}, ${U(11)}, ${U(1)}, '2027-01-05 13:00+05:30', '2027-01-05 14:00+05:30');`);
await no('hourly schedule without a time window', `insert into schedules (template_id, name, frequency, start_date) values (${U(10)}, 'bad', 'hourly', '2027-01-01')`);
console.log(process.exitCode ? 'RESULT: some checks failed' : 'RESULT: all checks passed');
