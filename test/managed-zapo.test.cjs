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
const { createZapoManager } = require(
	path.join(build, 'Services/TenantActivation/zapo-manager')
);

test('adoption links only the approved matching customer and manages both existing PM2 records', async t => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kozz-managed-zapo-'));
	const store = createActivationStore(path.join(root, 'account.sqlite'));
	t.after(() => {
		store.close();
		fs.rmSync(root, { recursive: true, force: true });
	});
	const admin = { id: 'operator', role: 'operator' };
	const owner = { id: 'owner', role: 'customer' };
	const other = { id: 'other', role: 'customer' };
	const number = '+5511000000001';
	const processes = [
		['kozz-zapo', 'kozz-gramonta-bot', 'default', '5511000000001:42@s.whatsapp.net'],
		['machine-ai-zapo', 'machine-ai-chatbot', 'ai-test', null],
	].map(([name, instance, namespace, identity]) => {
		const directory = path.join(root, 'instances', instance, '.runtime/whatsapp');
		fs.mkdirSync(directory, { recursive: true });
		const database = new DatabaseSync(path.join(directory, 'zapo-auth.sqlite'));
		database.exec(
			'CREATE TABLE auth_credentials (session_id TEXT PRIMARY KEY, me_jid TEXT)'
		);
		if (identity)
			database
				.prepare('INSERT INTO auth_credentials VALUES (?, ?)')
				.run(namespace, identity);
		database.close();
		return {
			name,
			pm2_env: {
				status: 'online',
				pm_cwd: directory,
				pm_exec_path: path.join(root, 'framework/kozz-zapo/dist/index.js'),
				ZAPO_SESSION_ID: namespace,
				BOUNDARY_NAMESPACE: namespace,
			},
		};
	});
	const restarted = [];
	const run = async args => {
		if (args[0] === 'restart') restarted.push(args[1]);
		return { stdout: JSON.stringify(processes), stderr: '' };
	};
	const telemetry = async instance => ({
		connected: true,
		registered: instance.namespace === 'default',
		hasQr: instance.namespace !== 'default',
		ready: instance.namespace === 'default',
	});
	const manager = createZapoManager(store, root, run, telemetry);
	await assert.rejects(manager.adoptExisting(), { code: 'not_found' });
	const request = store.submit(owner, number);
	store.approve(admin, request.id, number, Date.now() + 86_400_000);
	assert.equal(store.listProvisioningQueue(admin).length, 1);
	const adopted = await manager.adoptExisting();
	assert.deepEqual(adopted, [
		{ processName: 'kozz-zapo', linked: true },
		{ processName: 'machine-ai-zapo', linked: false },
	]);
	assert.deepEqual(await manager.adoptExisting(), adopted);
	assert.equal(store.listProvisioningQueue(admin).length, 0);
	assert.equal(await manager.customer(other.id), null);
	assert.deepEqual(await manager.customer(owner.id), { state: 'online' });
	assert.deepEqual(
		(await manager.list()).map(item => item.state),
		['online', 'waiting_for_pairing']
	);
	await assert.rejects(manager.restart('kozz-bot'), { code: 'not_found' });
	await manager.restart('kozz-zapo');
	assert.deepEqual(restarted, ['kozz-zapo']);
	const primary = new DatabaseSync(
		path.join(processes[0].pm2_env.pm_cwd, 'zapo-auth.sqlite')
	);
	primary.exec(
		"UPDATE auth_credentials SET me_jid = '5511000000002@s.whatsapp.net'"
	);
	primary.close();
	assert.deepEqual(await manager.customer(owner.id), { state: 'number_mismatch' });
});
