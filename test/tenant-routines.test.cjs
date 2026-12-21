const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const build = process.env.KOZZ_TEST_APP_BUILD || path.resolve(__dirname, '../dist');
const { createRoutines, next } = require(
	path.join(build, 'Services/TenantAI/routines')
);
const config = {
	prompt: 'Informe pendências',
	day: null,
	zone: 'America/Sao_Paulo',
	time: '08:00',
	actions: [],
};
test('daily and weekly local time, persistence, concurrent ticks, failure and pause', async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routine-'));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	let now = Date.parse('2026-12-21T10:59:00Z'),
		count = 0;
	const file = path.join(dir, 'test.db');
	const open = () =>
		createRoutines(
			file,
			async () => {
				if (++count === 2) throw Error();
				return 'Resultado';
			},
			() => now
		);
	let db = open();
	assert.equal(next({ ...config, day: 2 }, now), Date.parse('2026-12-22T11:00:00Z'));
	assert.equal(
		next(
			{ ...config, zone: 'America/New_York' },
			Date.parse('2026-03-07T14:00:00Z')
		),
		Date.parse('2026-03-08T12:00:00Z')
	);
	assert.throws(() => db.save('a', { ...config, time: '32:05' }));
	assert.throws(() => db.save('a', { ...config, day: 7 }));
	assert.throws(() => db.save('a', { ...config, zone: 'Mars' }));
	db.save('a', config);
	db.close();
	db = open();
	assert.equal(db.view('a').due, now + 60000);
	now += 60000;
	await Promise.all([db.tick(), db.tick(), db.run('a', true)]);
	assert.equal(count, 1);
	assert.equal(db.view('a').history[0].result, 'Resultado');
	assert.equal(db.view('b').config, null);
	db.save('a', config, true);
	now += 86400000;
	await db.tick();
	assert.equal(count, 1);
	await db.run('a', true);
	assert.equal(db.view('a').history[0].status, 'falha');
	db.save('a', config);
	now += 86400000;
	await db.tick();
	assert.equal(count, 3);
	db.close();
});

test('a claimed occurrence survives restart without retrying an uncertain action', async t => {
	const { DatabaseSync } = require('node:sqlite');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routine-recovery-'));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const file = path.join(dir, 'db');
	let calls = 0;
	const open = () =>
		createRoutines(file, async () => {
			calls++;
			return 'ok';
		});
	let db = open();
	db.save('a', config);
	db.close();
	const interrupted = new DatabaseSync(file);
	interrupted.exec(
		"UPDATE routines SET running='x'; INSERT INTO runs VALUES('x','a',1,'executando','','[]')"
	);
	interrupted.close();
	db = open();
	db.recover();
	await db.tick();
	assert.equal(db.view('a').running, false);
	assert.equal(db.view('a').history[0].status, 'falha');
	assert.equal(calls, 0);
	db.close();
});
