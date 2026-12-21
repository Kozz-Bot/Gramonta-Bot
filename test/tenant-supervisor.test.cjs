const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { test } = require('node:test');

const build = process.env.KOZZ_TEST_APP_BUILD || path.resolve(__dirname, '../dist');
const services = path.join(build, 'Services/TenantActivation');
const { assertSocketOwners, verifySupervisor } = require(
	path.join(services, 'pm2-supervisor')
);
const { assertConnectInventory, invokePm2 } = require(path.join(services, 'pm2'));

test('requires a unique pair of listeners owned by the same daemon', () => {
	const files = ['/tmp/home/rpc.sock', '/tmp/home/pub.sock'];
	const row = (i, file, flag = '00010000') =>
		'0: 2 0 ' + flag + ' 0001 01 ' + i + ' ' + file + '\n';
	const rpc = row(11, files[0]);
	const pub = row(12, files[1]);
	const check = table =>
		assertSocketOwners(table, files, new Set(['socket:[11]', 'socket:[12]']));
	check(rpc + pub + row(13, files[0], '00000000'));
	for (const bad of [
		rpc,
		pub,
		rpc + pub + row(13, files[0]),
		rpc + row(14, files[1]),
	])
		assert.throws(() => check(bad), /supervisor/);
});

test('rejects partial and duplicate PM2 inventories before provisioning', () => {
	const bot = { name: 'kozz-bot' },
		gateway = { name: 'kozz-connect-gw' };
	assertConnectInventory([bot, gateway]);
	for (const entries of [
		[],
		[bot],
		[gateway],
		[bot, gateway, bot],
		[{ name: 'kozz-bot-instance' }],
	])
		assert.throws(() => assertConnectInventory(entries), /Inventário/);
});

test('missing or stale pid never invokes the PM2 CLI', async t => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-supervisor-'));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const env = { ...process.env };
	try {
		process.env.PM2_HOME = dir;
		process.env.PATH = dir;
		fs.writeFileSync(path.join(dir, 'pm2'), '#!/bin/sh\n: > "$PM2_HOME/invoked"\n', {
			mode: 0o700,
		});
		await assert.rejects(invokePm2(['jlist']), /supervisor/);
		fs.writeFileSync(path.join(dir, 'pm2.pid'), String(process.pid));
		await assert.rejects(invokePm2(['restart', 'fake']), /supervisor/);
		assert.equal(fs.existsSync(path.join(dir, 'invoked')), false);
		fs.writeFileSync(path.join(dir, 'pm2.pid'), '../');
		await assert.rejects(verifySupervisor(dir), /supervisor/);
	} finally {
		process.env.PATH = env.PATH;
		if (env.PM2_HOME === undefined) delete process.env.PM2_HOME;
		else process.env.PM2_HOME = env.PM2_HOME;
	}
});
