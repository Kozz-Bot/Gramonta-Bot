const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const build = process.env.KOZZ_TEST_APP_BUILD || path.resolve(__dirname, '../dist');
const { createActivationStore } = require(
	path.join(build, 'Services/TenantActivation/store')
);
const { createPairingManager } = require(
	path.join(build, 'Services/TenantActivation/pairing')
);

test('paid requests start isolated pairing workers once and only their account receives a fresh QR', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kozz-tenant-pairing-'));
	const store = createActivationStore(path.join(root, 'activation.sqlite'));
	t.after(() => {
		store.close();
		fs.rmSync(root, { recursive: true, force: true });
	});
	const launches = [];
	const restarts = [];
	const processes = [];
	const script = path.join(root, 'pairing-worker.js');
	const run = async args => {
		if (args[0] === 'start') {
			launches.push(args);
			processes.push({
				name: args[args.indexOf('--name') + 1],
				pid: 1,
				pm2_env: {
					status: 'online',
					pm_cwd: args[args.indexOf('--cwd') + 1],
					pm_exec_path: args[1],
				},
			});
		}
		if (args[0] === 'restart') restarts.push(args[1]);
		return { stdout: JSON.stringify(processes), stderr: '' };
	};
	const workers = createPairingManager(
		store,
		path.join(root, 'pairing'),
		script,
		run
	);
	const admin = { id: 'operator', role: 'operator' };
	const one = { id: 'one', role: 'customer' };
	const two = { id: 'two', role: 'customer' };
	const existing = { id: 'existing', role: 'customer' };
	const phone = '+5511000000001';
	const existingPhone = '+5511000000003';
	const oneRequest = store.submit(one, phone);
	store.submit(two, '+5511000000002');
	const legacyRequest = store.submit(existing, existingPhone);
	const paidThrough = Date.now() + 300_000;
	store.approve(admin, legacyRequest.id, existingPhone, paidThrough);
	store.adoptZapo(admin, 'kozz-zapo', existingPhone);
	await workers.provision();
	assert.equal(launches.length, 0);
	store.approve(admin, oneRequest.id, phone, paidThrough);
	await Promise.all([
		workers.provision(),
		createPairingManager(store, path.join(root, 'pairing'), script, run).provision(),
		workers.retry(one.id),
	]);
	assert.equal(launches.length, 1);
	const directory = path.join(root, 'pairing', oneRequest.id);
	assert.deepEqual(
		JSON.parse(fs.readFileSync(path.join(directory, 'pairing-config.json'), 'utf8')),
		{ number: phone, paidThrough }
	);
	assert.deepEqual(workers.customerState(one.id), { state: 'starting' });
	const stateFile = path.join(directory, 'pairing-state.json');
	const image = Buffer.from('synthetic image').toString('base64');
	const write = expiresAt =>
		fs.writeFileSync(stateFile, JSON.stringify({ state: 'qr', image, expiresAt }));
	write(Date.now() + 20000);
	const fresh = workers.customerState(one.id);
	assert.equal(fresh.qr, 'data:image/svg+xml;base64,' + image);
	assert.ok(fresh.expiresInMs > 0 && fresh.expiresInMs <= 20000);
	assert.equal((await workers.retry(one.id)).qr, fresh.qr);
	assert.equal(restarts.length, 0);
	assert.equal(workers.customerState(two.id), null);
	assert.equal(workers.customerState(existing.id), null);
	write(Date.now() - 1);
	assert.deepEqual(workers.customerState(one.id), { state: 'refreshing_qr' });
	await workers.retry(one.id);
	assert.equal(restarts.length, 0);
	write(Date.now() - 6000);
	assert.deepEqual(workers.customerState(one.id), { state: 'pairing_idle', canRetry: true });

	const secondPhone = '+5511000000004';
	const secondRequest = store.create(one, secondPhone, true);
	store.approve(admin, secondRequest.id, secondPhone, paidThrough, true);
	await workers.retry(one.id, secondRequest.id);
	assert.equal(launches.length, 2);
	const secondDir = path.join(root, 'pairing', secondRequest.id);
	assert.deepEqual(
		JSON.parse(fs.readFileSync(path.join(secondDir, 'pairing-config.json'), 'utf8')),
		{ number: secondPhone, paidThrough }
	);
	assert.deepEqual(await workers.retry(one.id, secondRequest.id), {
		state: 'starting',
	});
	await assert.rejects(workers.retry(two.id, secondRequest.id), {
		code: 'not_found',
	});
	assert.deepEqual(workers.customerState(one.id, oneRequest.id), {
		state: 'pairing_idle', canRetry: true,
	});
	fs.writeFileSync(stateFile, JSON.stringify({ state: 'number_mismatch' }));
	assert.deepEqual(workers.customerState(one.id), { state: 'number_mismatch', canRetry: true });
	const database = path.join(directory, 'zapo-auth.sqlite');
	fs.writeFileSync(database, 'preserved test database');
	assert.deepEqual(await workers.retry(one.id), { state: 'starting' });
	assert.deepEqual(restarts, [`kozz-zapo-pair-${oneRequest.id}`]);
	assert.equal(fs.readFileSync(database, 'utf8'), 'preserved test database');

	const stale = new Date(Date.now() - 60_000);
	fs.utimesSync(stateFile, stale, stale);
	assert.deepEqual(workers.customerState(one.id), { state: 'unavailable', canRetry: true });
	assert.deepEqual(await workers.retry(one.id), { state: 'starting' });
	assert.equal(restarts.length, 2);
	fs.writeFileSync(stateFile, JSON.stringify({ state: 'paired' }));
	assert.deepEqual(await workers.retry(one.id), { state: 'paired' });
	assert.equal(restarts.length, 2);
});

test('a round shares its initial inventory and refuses effects when the lease expires during revalidation', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kozz-lease-'));
	let now = 10;
	const store = createActivationStore(path.join(root, 'activations.sqlite'), () => now);
	t.after(() => {
		store.close();
		fs.rmSync(root, { recursive: true, force: true });
	});
	const admin = { id: 'admin', role: 'operator' };
	for (const id of ['1', '2']) {
		const number = '+551100000000' + id;
		const record = store.create({ role: 'customer', id }, number);
		store.approve(admin, record.id, number, 90000);
	}
	const calls = [];
	const run = async args => {
		calls.push(args[0]);
		if (calls.length === 3) now += 31000;
		return { stdout: '[]' };
	};
	await createPairingManager(store, root, path.join(root, 'pair.js'), run).provision();
	assert.deepEqual(calls, ['jlist', 'jlist', 'jlist']);
	assert.equal(store.unstartedPairing(admin).length, 2);
});
