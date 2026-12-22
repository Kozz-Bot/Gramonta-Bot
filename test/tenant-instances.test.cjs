const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');

const build = process.env.KOZZ_TEST_APP_BUILD || path.resolve(__dirname, '../dist');
const { createActivationStore } = require(
	path.join(build, 'Services/TenantActivation/store')
);
const { createInstanceManager } = require(
	path.join(build, 'Services/TenantActivation/instance-manager')
);

test('paired accounts start separate bot and ZAPO workers and recover a partial launch', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kozz-tenant-instances-'));
	let clock = Date.now() - 60_000;
	const store = createActivationStore(
		path.join(root, 'activations.sqlite'),
		() => clock
	);
	t.after(() => {
		store.close();
		fs.rmSync(root, { recursive: true, force: true });
	});
	const admin = { id: 'operator', role: 'operator' };
	function pair(
		id,
		number,
		aiEnabled,
		{ savedNumber = number, expiration = Date.now() + 300_000 } = {}
	) {
		const request = store.create({ id, role: 'customer' }, number, aiEnabled);
		store.approve(admin, request.id, number, expiration, aiEnabled);
		const directory = path.join(root, request.id);
		fs.mkdirSync(directory);
		fs.writeFileSync(
			path.join(directory, 'pairing-state.json'),
			'{"state":"paired"}'
		);
		const db = new DatabaseSync(path.join(directory, 'zapo-auth.sqlite'));
		db.exec(
			'CREATE TABLE auth_credentials (session_id TEXT PRIMARY KEY, me_jid TEXT)'
		);
		db.prepare("INSERT INTO auth_credentials VALUES ('default', ?)").run(
			savedNumber.slice(1) + ':1@s.whatsapp.net'
		);
		db.close();
		return request.id;
	}

	const a = pair('owner', '+5511000000001', false);
	const b = pair('owner', '+5511000000002', true);
	pair('wrong', '+5511000000003', false, { savedNumber: '+5511000000004' });
	pair('expired', '+5511000000005', false, { expiration: Date.now() - 1000 });
	const pairScript = path.join(root, 'pair.js');
	const activePair = {
		name: 'kozz-zapo-pair-' + a,
		pid: 123,
		pm2_env: {
			pm_cwd: path.join(root, a),
			pm_exec_path: pairScript,
			status: 'online',
		},
	};
	const processes = [activePair];
	const calls = [];
	let failBoundary = true;
	const runPm2 = async (args, env) => {
		if (args[0] === 'jlist')
			return { stdout: JSON.stringify(processes), stderr: '' };
		calls.push({ args, env });
		if (args[0] === 'start') {
			const name = args[args.indexOf('--name') + 1];
			assert.ok(args.includes('--force'));
			if (name === 'kozz-zapo-' + b && failBoundary) {
				failBoundary = false;
				throw new Error('simulated PM2 error');
			}
			assert.ok(!processes.some(entry => entry.name === name));
			processes.push({
				name,
				pid: 1000 + processes.length,
				pm2_env: {
					pm_cwd: args[args.indexOf('--cwd') + 1],
					pm_exec_path: args[1],
					status: 'online',
					env,
				},
			});
		}
		if (args[0] === 'restart' && env) {
			const entry = processes.find(item => item.name === args[1]);
			entry.pm2_env.env = env;
			entry.pm2_env.status = 'online';
			entry.pid = 5000;
		}
		if (args[0] === 'stop') {
			const entry = processes.find(item => item.name === args[1]);
			entry.pm2_env.status = 'stopped';
			entry.pid = 0;
		}
		return { stdout: '', stderr: '' };
	};
	const options = {
		root,
		pairScript,
		runPm2,
		key: path.join(root, 'fixture.pem'),
		botScript: path.join(root, 'bot.js'),
		zapoScript: path.join(root, 'zapo.js'),
		readStatus: async ({ namespace, boundary, requiredHandlers }) => {
			const tenant = namespace.replace('tenant-', '');
			assert.equal(boundary, 'kozz-zapo-' + tenant);
			assert.equal(requiredHandlers.includes('ai'), tenant === b);
			return {
				connected: true,
				registered: true,
				ready: true,
				hasQr: false,
				botReady: true,
			};
		},
	};
	const manager = createInstanceManager(store, options);
	await Promise.all([
		manager.provision(),
		createInstanceManager(store, options).provision(),
	]);
	assert.deepEqual(
		calls.map(call => call.env.KOZZ_NAMESPACE || call.env.BOUNDARY_NAMESPACE),
		['tenant-' + b, 'tenant-' + b]
	);
	assert.equal(calls[0].env.KOZZ_TENANT_AI_ENABLED, 'true');

	activePair.pid = 0;
	activePair.pm2_env.status = 'stopped';
	clock += 31_000;
	await manager.provision();
	await manager.provision();
	const started = processes.filter(entry => entry.name !== activePair.name);
	assert.equal(started.length, 4);
	assert.equal(calls.length, 5);
	assert.equal(
		fs.readlinkSync(path.join(root, a, 'bot/keys/privatekey.pem')),
		options.key
	);
	assert.equal(
		fs.readlinkSync(path.join(root, b, 'keys/privatekey.pem')),
		options.key
	);
	assert.deepEqual(await manager.customer('owner', a), { state: 'online' });
	assert.deepEqual(await manager.customer('owner', b), { state: 'online' });
	assert.deepEqual(await manager.customer('wrong'), { state: 'relink_required' });
	assert.equal(await manager.customer('someone-else'), null);
	assert.equal(await manager.customer('someone-else', a), null);
	assert.deepEqual((await manager.list()).map(item => item.state).sort(), [
		'expired',
		'online',
		'online',
		'relink_required',
	]);
	await assert.rejects(manager.restart(activePair.name), { code: 'not_found' });
	await manager.restart('kozz-zapo-' + a);
	assert.deepEqual(
		calls.slice(-2).map(call => call.args),
		[
			['restart', 'kozz-bot-' + a],
			['restart', 'kozz-zapo-' + a],
		]
	);

	const beforeRenewal = store.operatorInstance(admin, a);
	const renewedUntil = Date.now() + 900_000;
	const renewed = store.operatorEdit(admin, a, beforeRenewal.revision, {
		number: beforeRenewal.whatsappNumber, aiEnabled: false, paidThrough: renewedUntil,
	});
	const runtimeStart = calls.length;
	await manager.provision();
	await manager.provision();
	const updates = calls.slice(runtimeStart);
	assert.equal(updates.length, 2);
	assert.ok(updates.every(call => call.args.includes('--update-env')));
	assert.ok(updates.every(call => call.env.KOZZ_TENANT_PAID_THROUGH === String(renewedUntil)));

	const archived = store.operatorArchive(admin, a, renewed.revision, true);
	assert.equal(await manager.customer('owner', a), null);
	assert.equal(manager.automationTarget('owner', a), null);
	await manager.provision();
	assert.deepEqual(calls.slice(-2).map(call => call.args), [
		['stop', 'kozz-bot-' + a], ['stop', 'kozz-zapo-' + a],
	]);
	assert.ok(fs.existsSync(path.join(root, a, 'zapo-auth.sqlite')));
	store.operatorArchive(admin, a, archived.revision, false);
	await manager.provision();
	assert.deepEqual(calls.slice(-2).map(call => call.args), [
		['restart', 'kozz-bot-' + a, '--update-env'],
		['restart', 'kozz-zapo-' + a, '--update-env'],
	]);
	assert.deepEqual(await manager.customer('owner', a), { state: 'online' });
});

test(
	'slow PM2, orphan, changed script and stale observations are isolated by activation',
	{ timeout: 5000 },
	async t => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kozz-reconcile-'));
		const store = createActivationStore(path.join(root, 'activations.sqlite'));
		t.after(() => {
			store.close();
			fs.rmSync(root, { recursive: true, force: true });
		});
		const admin = { id: 'admin', role: 'operator' };
		const botScript = path.join(root, 'bot.js');
		const zapoScript = path.join(root, 'zapo.js');
		function pair(index) {
			const number = '+551100000000' + index;
			const { id } = store.create(
				{ id: 'account-' + index, role: 'customer' },
				number
			);
			store.approve(admin, id, number, Date.now() + 120000);
			const dir = path.join(root, id);
			fs.mkdirSync(dir);
			fs.writeFileSync(path.join(dir, 'pairing-state.json'), '{"state":"paired"}');
			const db = new DatabaseSync(path.join(dir, 'zapo-auth.sqlite'));
			db.exec('CREATE TABLE auth_credentials(session_id TEXT,me_jid TEXT)');
			db.prepare("INSERT INTO auth_credentials VALUES ('default',?)").run(
				number.slice(1) + '@s.whatsapp.net'
			);
			db.close();
			return id;
		}
		const [slow, orphan, wrong, changed] = [1, 2, 3, 4].map(pair);
		const bot = id => ({
			name: 'kozz-bot-' + id,
			pid: 1,
			pm2_env: {
				status: 'online',
				pm_cwd: path.join(root, id, 'bot'),
				pm_exec_path: botScript,
				KOZZ_TENANT_REVISION: '1',
				KOZZ_CONNECT_DATA_DIR: root,
			},
		});
		const entries = [bot(orphan), bot(wrong)];
		entries[1].pm2_env.pm_exec_path = path.join(root, 'unknown.js');
		const calls = [];
		let polls = 0;
		const blocked = Promise.withResolvers();
		const healthy = Promise.withResolvers();
		const started = Promise.withResolvers();
		const runPm2 = async args => {
			if (args[0] === 'jlist') {
				if (++polls === 2) store.operatorArchive(admin, changed, 1, true);
				return { stdout: JSON.stringify(entries) };
			}
			const name = args[args.indexOf('--name') + 1];
			calls.push(name);
			if (name === 'kozz-bot-' + slow) {
				started.resolve();
				await blocked.promise;
				throw new Error('PM2 timeout');
			}
			if (name === 'kozz-zapo-' + orphan) healthy.resolve();
			return { stdout: '' };
		};
		const manager = createInstanceManager(store, {
			root,
			dataDir: root,
			botScript,
			zapoScript,
			runPm2,
		});
		const round = manager.provision();
		try {
			await Promise.all([started.promise, healthy.promise]);
			assert.deepEqual(calls.sort(), ['kozz-bot-' + slow, 'kozz-zapo-' + orphan]);
		} finally {
			blocked.resolve();
		}
		await round;
		assert.equal(calls.length, 2);
		assert.ok(polls >= 3);
	}
);
