const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { promisify } = require('node:util');
const appBuild =
	process.env.KOZZ_TEST_APP_BUILD || path.resolve(__dirname, '../dist');
const modulePath = path.join(appBuild, 'Services/TenantActivation/store');
const { createActivationStore } = require(modulePath);

const customer = { id: 'account-a', role: 'customer' };
const other = { id: 'account-b', role: 'customer' };
const operator = { id: 'operator-a', role: 'operator' };
const number = '+5511000000001';
const newNumber = '+5511000000002';
const paidThrough = Date.UTC(2030, 1, 1);
const openedAt = Date.UTC(2030, 0, 1);

function setup(t) {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kozz-activation-'));
	const file = path.join(directory, 'activations.sqlite');
	const connections = [];
	t.after(() => {
		for (const connection of connections) connection.close();
		fs.rmSync(directory, { recursive: true, force: true });
	});
	const open = (now = () => openedAt) => {
		const store = createActivationStore(file, now);
		connections.push(store);
		return store;
	};
	return { open, file };
}

test('a customer can see only their own pending request and cannot release provisioning', t => {
	const { open, file } = setup(t);
	const store = open();
	const pending = store.submit(customer, '+55 (11) 00000-0001');
	assert.deepEqual(pending, {
		id: pending.id,
		whatsappNumber: number,
		aiEnabled: false,
		status: 'pending',
		createdAt: openedAt,
		approvedAt: null,
		paidThrough: null,
	});
	assert.deepEqual(store.submit(customer, number), pending);
	assert.deepEqual(store.customerStatus(customer), pending);
	assert.equal(store.customerStatus(other), null);
	assert.equal(store.findPending(operator, number)[0].accountId, customer.id);
	assert.throws(() => store.submit(customer, '11 00000-0001'), {
		code: 'invalid_number',
	});
	assert.throws(() => store.approve(customer, pending.id, number, paidThrough), {
		code: 'forbidden',
	});
	assert.throws(() => store.findPending(customer, number), { code: 'forbidden' });
	assert.throws(() => store.listProvisioningQueue(customer), { code: 'forbidden' });
	assert.deepEqual(store.listProvisioningQueue(operator), []);
	assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('an operator approves the exact number found with a future paid-through date', t => {
	const { open } = setup(t);
	const store = open();
	const original = store.submit(customer, number);
	const changed = store.submit(customer, newNumber);
	assert.equal(changed.id, original.id);
	assert.throws(() => store.approve(operator, original.id, number, paidThrough), {
		code: 'number_changed',
	});
	assert.throws(() => store.approve(operator, original.id, newNumber, openedAt), {
		code: 'invalid_paid_through',
	});
	assert.deepEqual(store.listProvisioningQueue(operator), []);
	const approved = store.approve(operator, changed.id, newNumber, paidThrough);
	assert.equal(approved.request.approvedBy, operator.id);
	assert.equal(approved.request.approvedAt, openedAt);
	assert.equal(store.customerStatus(customer).status, 'approved');
	assert.equal(store.customerStatus(customer).paidThrough, paidThrough);
	assert.throws(() => store.submit(customer, number), { code: 'already_approved' });

	const reopened = open(() => paidThrough + 1);
	const retry = reopened.approve(
		{ ...operator, id: 'operator-b' },
		changed.id,
		newNumber,
		paidThrough + 2
	);
	assert.deepEqual({ ...retry.request }, approved.request);
	assert.deepEqual({ ...retry.job }, approved.job);
	assert.deepEqual(
		reopened.listProvisioningQueue(operator).map(job => ({ ...job })),
		[approved.job]
	);
});

test('operator changes numbers on the account without transferring the archived pairing job', t => {
	const { open } = setup(t);
	const store = open();
	const pending = store.operatorCreate(operator, customer.id, number, false);
	const corrected = store.operatorEdit(operator, pending.id, pending.revision, {
		number: newNumber, aiEnabled: true,
	});
	assert.equal(corrected.id, pending.id);
	assert.equal(corrected.whatsappNumber, newNumber);
	assert.throws(() => store.operatorArchive(operator, pending.id, pending.revision, true), {
		code: 'stale_instance',
	});
	const { request: approved } = store.approve(operator, corrected.id, newNumber, paidThrough, true);
	assert.throws(() => store.operatorEdit(operator, approved.id, approved.revision, {
		number, aiEnabled: true,
	}), { code: 'number_changed' });

	const replacement = store.operatorEdit(operator, approved.id, approved.revision, {
		number, aiEnabled: true, replaceNumber: true,
	});
	assert.notEqual(replacement.id, approved.id);
	assert.equal(replacement.accountId, customer.id);
	assert.equal(replacement.paidThrough, paidThrough);
	assert.equal(replacement.aiEnabled, 1);
	assert.deepEqual(store.customerActivations(customer).map(item => item.id), [replacement.id]);
	assert.equal(store.customerPairing(customer, approved.id), null);
	assert.deepEqual(store.listArchivedProvisioning(operator).map(job => job.activationId), [approved.id]);
	assert.deepEqual(store.unstartedPairing(operator).map(job => job.activationId), [replacement.id]);

	const archived = open().operatorInstance(operator, approved.id);
	assert.equal(archived.archivedAt, openedAt);
	assert.equal(archived.replacedBy, replacement.id);
	assert.throws(() => store.operatorArchive(operator, archived.id, archived.revision, false), {
		code: 'replaced',
	});
	assert.throws(() => store.operatorEdit(customer, replacement.id, replacement.revision, {
		number: newNumber, aiEnabled: false, replaceNumber: true,
	}), { code: 'forbidden' });
	store.adoptZapo(operator, 'kozz-zapo', number);
	assert.throws(() => store.operatorArchive(operator, replacement.id, replacement.revision, true), {
		code: 'forbidden',
	});
	assert.equal(store.customerZapo(customer, replacement.id).processName, 'kozz-zapo');
});

test('unverified users cannot reserve a number by submitting first', t => {
	const { open } = setup(t);
	const store = open();
	const first = store.submit(customer, number);
	const second = store.submit(other, number);
	assert.equal(store.findPending(operator, number).length, 2);
	store.approve(operator, second.id, number, paidThrough);
	assert.throws(() => open().approve(operator, first.id, number, paidThrough), {
		code: 'number_taken',
	});
	assert.equal(store.customerStatus(customer).status, 'pending');
	assert.equal(store.listProvisioningQueue(operator).length, 1);
});

test('migration keeps approval IDs, provisioning jobs, leases and adopted sessions while allowing more numbers', t => {
	const { open, file } = setup(t);
	const db = new DatabaseSync(file);
	try {
		db.exec(`
			CREATE TABLE activation_requests (
				id TEXT PRIMARY KEY NOT NULL, account_id TEXT NOT NULL UNIQUE,
				whatsapp_number TEXT NOT NULL, created_at INTEGER NOT NULL, approved_at INTEGER,
				approved_by TEXT, paid_through INTEGER
			) STRICT;
			CREATE TABLE provisioning_queue (
				id TEXT PRIMARY KEY NOT NULL, activation_id TEXT NOT NULL UNIQUE
					REFERENCES activation_requests (id), created_at INTEGER NOT NULL
			) STRICT;
			CREATE TABLE managed_zapo (
				process_name TEXT PRIMARY KEY NOT NULL, activation_id TEXT UNIQUE
					REFERENCES activation_requests (id), adopted_at INTEGER NOT NULL
			) STRICT;
			CREATE TABLE pairing_claims (
				activation_id TEXT PRIMARY KEY REFERENCES activation_requests (id),
				lease_until INTEGER NOT NULL DEFAULT 0, started INTEGER NOT NULL DEFAULT 0
			) STRICT;
			INSERT INTO activation_requests VALUES
				('legacy-a', 'account-a', '${number}', 1, 2, 'operator-a', ${paidThrough}),
				('legacy-b', 'account-b', '${newNumber}', 1, 2, 'operator-a', ${paidThrough});
			INSERT INTO provisioning_queue VALUES
				('job-a', 'legacy-a', 2), ('job-b', 'legacy-b', 2);
			INSERT INTO managed_zapo VALUES ('kozz-zapo', 'legacy-a', 2);
			INSERT INTO pairing_claims VALUES ('legacy-b', ${openedAt + 60_000}, 1);
		`);
	} finally {
		db.close();
	}

	const store = open();
	const legacy = store.customerStatus(customer);
	assert.equal(legacy.id, 'legacy-a');
	assert.equal(legacy.paidThrough, paidThrough);
	assert.equal(legacy.aiEnabled, false);
	assert.equal(store.customerZapo(customer, legacy.id).processName, 'kozz-zapo');
	assert.equal(store.customerPairing(other, 'legacy-b').id, 'job-b');
	assert.equal(store.claimPairing(operator, 'legacy-b', true), null);
	assert.equal(store.customerZapo(other, legacy.id), null);

	const added = store.create(customer, '+5511000000003', true);
	assert.deepEqual(store.create(customer, added.whatsappNumber, true), added);
	assert.throws(() => store.create(customer, added.whatsappNumber, false), {
		code: 'number_taken',
	});
	assert.throws(() => store.submit(customer, number, true, added.id), {
		code: 'number_taken',
	});
	assert.deepEqual(open().customerActivations(customer), [legacy, added]);
	assert.equal(store.customerStatus(other, added.id), null);
	assert.deepEqual(store.customerStatus(customer, added.id), added);
	assert.equal(
		store.approve(operator, added.id, added.whatsappNumber, paidThrough, true).job
			.activationId,
		added.id
	);
	assert.deepEqual(
		store.listProvisioningQueue(operator).map(job => job.activationId),
		['legacy-b', added.id]
	);
});

test('queue failure rolls back the approval and leaves the request retryable', t => {
	const { open, file } = setup(t);
	const store = open();
	const pending = store.submit(customer, number);
	const database = new DatabaseSync(file);
	try {
		database.exec(`
			CREATE TRIGGER fail_queue BEFORE INSERT ON provisioning_queue
			BEGIN SELECT RAISE(ABORT, 'queue unavailable'); END;
		`);
		assert.throws(
			() => store.approve(operator, pending.id, number, paidThrough),
			/queue unavailable/
		);
		assert.equal(store.customerStatus(customer).status, 'pending');
		assert.deepEqual(store.listProvisioningQueue(operator), []);
		database.exec('DROP TRIGGER fail_queue;');
	} finally {
		database.close();
	}
	assert.equal(
		store.approve(operator, pending.id, number, paidThrough).job.activationId,
		pending.id
	);
	assert.equal(store.listProvisioningQueue(operator).length, 1);
});

test('Stripe migration from v2 preserves a paid legacy period without creating a reservation', t => {
	const { open, file } = setup(t);
	const initial = open();
	const pending = initial.submit(customer, number, true);
	const { request, job } = initial.approve(operator, pending.id, number, paidThrough, true);
	const claim = initial.claimPairing(operator, request.id, false);
	assert.ok(claim);
	initial.markPairingStarted(operator, request.id, claim.lease);
	const before = initial.operatorInstance(operator, request.id);
	const db = new DatabaseSync(file);
	try {
		// Remove only the additive v3 schema to get a paid v2 fixture.
		db.exec('DROP TABLE stripe_paid_invoice; DROP TABLE stripe_checkout; PRAGMA user_version=2');
		const result = open();
		assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
		assert.deepEqual(result.operatorInstance(operator, request.id), before);
		assert.equal(result.customerStatus(customer, request.id).paidThrough, paidThrough);
		assert.equal(result.customerPairing(customer, request.id).id, job.id);
		assert.equal(result.claimPairing(operator, request.id, false), null);
		assert.equal(result.stripe.current(request.id), undefined);
		assert.throws(() => result.stripe.reserve(customer.id, request.id, {
			priceId: 'price_synthetic', amount: 4990, live: false,
		}), { code: 'billing_conflict' });
		assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stripe_checkout').get().count, 0);
		assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stripe_paid_invoice').get().count, 0);
	} finally {
		db.close();
	}
});

test('two processes approving the same request enqueue exactly one provisioning job', async t => {
	const { open, file } = setup(t);
	const store = open();
	const pending = store.submit(customer, number);
	const script = `
		const [modulePath, file, requestId, number, openedAt, paidThrough, id] = process.argv.slice(1);
		const { createActivationStore } = require(modulePath);
		const store = createActivationStore(file, () => Number(openedAt));
		try {
			store.approve({ id, role: 'operator' }, requestId, number, Number(paidThrough));
		} finally {
			store.close();
		}
	`;
	const run = promisify(execFile);
	await Promise.all(
		['operator-1', 'operator-2'].map(id =>
			run(
				process.execPath,
				[
					'-e',
					script,
					modulePath,
					file,
					pending.id,
					number,
					String(openedAt),
					String(paidThrough),
					id,
				],
				{ env: {}, timeout: 10_000 }
			)
		)
	);
	const jobs = store.listProvisioningQueue(operator);
	assert.equal(jobs.length, 1);
	assert.equal(jobs[0].activationId, pending.id);
	assert.equal(jobs[0].paidThrough, paidThrough);
});

test('channel policy and a running worker reject stale revisions and transferred numbers', t => {
	const { rights } = require(
		path.join(appBuild, 'Services/TenantActivation/subscription')
	);
	const { workerAccess } = require(
		path.join(appBuild, 'Services/TenantActivation/worker-access')
	);
	const { open, file } = setup(t);
	const store = open();
	const pending = store.submit(customer, number, true);
	const plan = { status: 'approved', paidThrough, aiEnabled: true, revision: 1 };
	for (const [record, time, base, ai] of [
		[{ ...plan, status: 'pending' }, openedAt, false, false],
		[plan, paidThrough, false, false],
		[plan, paidThrough - 1, true, true],
		[{ ...plan, aiEnabled: false }, openedAt, true, false],
		[{ ...plan, archivedAt: openedAt }, openedAt, false, false],
		[{ ...plan, revision: 2 }, openedAt, false, false],
	]) {
		const access = rights(record, time, 1);
		assert.deepEqual(access, {
			whatsapp: base,
			automate: base,
			events: base,
			ai,
			assistant: ai,
			mcp: ai,
			routines: ai,
		});
	}
	function launch(record) {
		const worker = workerAccess({
			KOZZ_CONNECT_DATA_DIR: path.dirname(file),
			KOZZ_NAMESPACE: 'tenant-' + record.id,
			KOZZ_TENANT_ID: record.id,
			KOZZ_TENANT_NUMBER: record.whatsappNumber,
			KOZZ_TENANT_REVISION: String(record.revision),
			KOZZ_TENANT_AI_ENABLED: String(Boolean(record.aiEnabled)),
			KOZZ_TENANT_PAID_THROUGH: String(record.paidThrough),
		});
		t.after(() => worker.close());
		return worker;
	}
	const { request } = store.approve(operator, pending.id, number, paidThrough, true);
	const worker = launch(request);
	assert.equal(worker.allowed(paidThrough - 1, true), true);
	assert.equal(worker.allowed(paidThrough), false);
	const renewed = store.operatorEdit(operator, request.id, 1, {
		number,
		aiEnabled: false,
		paidThrough: paidThrough + 5000,
	});
	assert.equal(worker.allowed(openedAt, true), false);
	const base = launch(renewed);
	assert.equal(base.allowed(paidThrough), true);
	assert.equal(base.allowed(openedAt, true), false);
	const next = store.operatorEdit(operator, request.id, renewed.revision, {
		number: newNumber,
		replaceNumber: true,
		aiEnabled: true,
	});
	assert.equal(base.allowed(openedAt), false);
	const current = launch(next);
	assert.equal(current.allowed(paidThrough, true), true);
	store.operatorArchive(operator, next.id, next.revision, true);
	assert.equal(current.allowed(openedAt), false);
});

test('a contended write measures lock wait and commits exactly once', async t => {
	const { Worker } = require('node:worker_threads');
	const { once } = require('node:events');
	const { channel } = require('node:diagnostics_channel');
	const timing = channel('kozz.connect.sqlite');
	const samples = [];
	const listener = sample => samples.push(sample);
	timing.subscribe(listener);
	t.after(() => timing.unsubscribe(listener));
	const { file, open } = setup(t);
	const store = open();
	const blocker = new Worker(
		`
		const {workerData,parentPort} = require('node:worker_threads');
		const db = new (require('node:sqlite').DatabaseSync)(workerData);
		db.exec('BEGIN IMMEDIATE');
		parentPort.postMessage(true);
		setTimeout(()=>{db.exec('ROLLBACK'); db.close();},150);
	`,
		{ eval: true, workerData: file }
	);
	await once(blocker, 'message');
	store.submit(customer, number);
	assert.equal(store.customerActivations(customer).length, 1);
	const last = samples.at(-1);
	assert.ok(last.ok && last.operation === 'begin' && last.durationMs >= 50);
	t.diagnostic('SQLite lock wait (ms) ' + Math.round(last.durationMs));
});

test('old databases upgrade, restore from offline copies and remain readable on rollback', t => {
	const { file } = setup(t);
	const { createTenantAiStore } = require(
		path.join(appBuild, 'Services/TenantAI/store')
	);
	const { connectRoot } = require(
		path.join(appBuild, 'Services/TenantActivation/storage')
	);
	assert.throws(() => connectRoot({ KOZZ_TENANT_ID: 'a' }));
	assert.throws(() => connectRoot({ KOZZ_CONNECT_DATA_DIR: '../other' }));
	assert.throws(() => createActivationStore('relative.sqlite'));
	const assistant = path.join(path.dirname(file), 'assistant.sqlite');
	const old = new DatabaseSync(file);
	old.exec(`CREATE TABLE activation_requests(id TEXT PRIMARY KEY, account_id TEXT, whatsapp_number TEXT, created_at INTEGER, approved_at INTEGER, approved_by TEXT, paid_through INTEGER);
	INSERT INTO activation_requests VALUES ('legacy','account-a','+5511000000001',1,2,'admin',999);
	CREATE TABLE provisioning_queue(id TEXT PRIMARY KEY, activation_id TEXT UNIQUE REFERENCES activation_requests(id),created_at INTEGER);
	INSERT INTO provisioning_queue VALUES ('job','legacy',2)`);
	old.close();
	const ai = new DatabaseSync(assistant);
	ai.exec(`CREATE TABLE actions(id TEXT PRIMARY KEY,account TEXT,activation TEXT,origin TEXT,source TEXT,kind TEXT,chat_id TEXT,preview TEXT,payload TEXT,status TEXT,created INTEGER,detail TEXT);
	INSERT INTO actions VALUES ('original','a','legacy','','','','','','','pending',2,NULL)`);
	ai.close();
	for (const db of [file, assistant]) fs.copyFileSync(db, db + '.backup');
	for (const restore of [false, true]) {
		if (restore)
			for (const db of [file, assistant]) fs.copyFileSync(db + '.backup', db);
		const store = createActivationStore(file, () => 10);
		assert.equal(store.customerPairing(customer, 'legacy').id, 'job');
		store.close();
		const bot = createTenantAiStore(assistant);
		const client = { name: 'synthetic', redirects: [] };
		const id = bot.register(client);
		bot.close();
		for (const db of [file, assistant]) {
			const check = new DatabaseSync(db);
			assert.equal(check.prepare('PRAGMA user_version').get().user_version, db === file ? 4 : 1);
			assert.equal(
				check.prepare('PRAGMA integrity_check').get().integrity_check,
				'ok'
			);
			assert.equal(check.prepare('PRAGMA foreign_key_check').get(), undefined);
			if (db === assistant)
				assert.equal(
					check.prepare('SELECT id,chat_name,hidden_at FROM actions').get().id,
					'original'
				);
			check.close();
		}
		if (process.env.KOZZ_ROLLBACK_BUILD) {
			const previous = path.resolve(process.env.KOZZ_ROLLBACK_BUILD, 'Services');
			const legacy = require(
				path.join(previous, 'TenantActivation/store')
			).createActivationStore(file, () => 10);
			assert.equal(legacy.customerPairing(customer, 'legacy').id, 'job');
			legacy.close();
			const code =
				'const store=require(process.argv[1]).createTenantAiStore(process.argv[2]);process.stdout.write(JSON.stringify(store.client(process.argv[3])))';
			assert.deepEqual(
				JSON.parse(
					require('node:child_process').execFileSync(
						process.execPath,
						['-e', code, path.join(previous, 'TenantAI/store'), assistant, id],
						{ encoding: 'utf8' }
					)
				),
				client
			);
		}
	}
	const newer = new DatabaseSync(file);
	newer.exec('PRAGMA user_version=5');
	newer.close();
	assert.throws(() => createActivationStore(file), /incompatível/);
});

test('a replacement retains one subscription and retires only after Stripe confirms the final paid cycle', t => {
	const { open } = setup(t);
	let clock = openedAt;
	const store = open(() => clock);
	const pending = store.create(customer, number, true);
	const offer = { priceId: 'price_test', amount: 4990, live: false };
	const attempt = store.stripe.reserve(customer.id, pending.id, offer);
	const link = { live: false, subscriptionId: 'sub_test', customerId: 'cus_test' };
	store.stripe.observe(attempt.id, { ...link, invoice: { id: 'in_one', from: openedAt, through: paidThrough } });
	const rev = store.controls(customer, pending.id).revision;
	const competing = store.create(other, newNumber, true);
	const lock = store.stripe.reserve(other.id, competing.id, offer);
	assert.throws(() => store.replaceNumber(customer, pending.id, rev, newNumber), { code: 'number_taken' });
	assert.equal(store.stripe.current(pending.id).id, attempt.id);
	store.stripe.observe(lock.id, { live: false, closed: 'expired' });
	const next = store.replaceNumber(customer, pending.id, rev, newNumber);
	assert.equal(store.stripe.numberLocked(number), false);
	assert.equal(store.stripe.numberLocked(newNumber), true);
	assert.throws(() => store.stripe.reserve(other.id, competing.id, offer), { code: 'number_taken' });
	assert.equal(store.customerPairing(customer, pending.id), null);
	assert.equal(store.customerPairing(customer, next).whatsappNumber, newNumber);
	assert.equal(store.listProvisioningQueue(operator).length, 1);
	const end = paidThrough + 28 * 86400000;
	store.stripe.observe(attempt.id, { ...link, invoice: { id: 'in_two', from: paidThrough, through: end } });
	assert.equal(store.customerStatus(customer, next).paidThrough, end);
	assert.equal(store.operatorInstance(operator, pending.id).paidThrough, paidThrough);
	const renewal = store.controls(operator, next);
	assert.equal(store.cancellationTarget(operator, next, renewal.revision).id, attempt.id);
	store.stripe.observe(attempt.id, { ...link, cancelAt: end });
	const moved = store.replaceNumber(operator, next, renewal.revision, number);
	assert.equal(store.controls(customer, moved).endsAt, end);
	clock = end;
	store.archiveEndedSubscriptions();
	assert.ok(store.customerStatus(customer, moved));
	clock = end - 1;
	store.stripe.observe(attempt.id, { ...link, closed: 'subscription', canceled: true });
	store.archiveEndedSubscriptions();
	assert.ok(store.customerStatus(customer, moved));
	clock = end;
	const reopened = open(() => clock);
	reopened.archiveEndedSubscriptions();
	reopened.archiveEndedSubscriptions();
	assert.equal(reopened.customerStatus(customer, moved), null);
	assert.equal(reopened.listProvisioningQueue(operator).length, 0);
	const archived = reopened.operatorInstance(operator, moved);
	assert.throws(() => reopened.operatorArchive(operator, moved, archived.revision, false), { code: 'billing_conflict' });
});
