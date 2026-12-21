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
