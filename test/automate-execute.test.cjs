const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createRequestExecutor } = require('../dist/Services/Automate/execute');
const { createAutomationStore } = require('../dist/Services/Automate/store');

const day = 86_400_000;
const request = {
	activationId: 'instance-a',
	key: 'request-1',
	fingerprint: '["/messages",{"text":"Oi"}]',
};
const errorResponse = error => {
	assert.equal(error.status, 504);
	return { status: 504, body: { error: error.message, uncertain: true } };
};

function database(t) {
	const dir = mkdtempSync(path.join(tmpdir(), 'kozz-automate-execute-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return path.join(dir, 'automate.sqlite');
}

test('request executor runs one effect, replays it and keeps the 24 hour window', async t => {
	let now = Date.now();
	const store = createAutomationStore(database(t), () => now);
	t.after(() => store.close());
	const execute = createRequestExecutor(() => store, assert.fail);
	const gate = Promise.withResolvers();
	let submissions = 0;
	const effect = async () => {
		submissions++;
		await gate.promise;
		return { submitted: true };
	};
	const first = execute(request, effect);
	try {
		await assert.rejects(execute(request, effect), {
			status: 409,
			code: 'idempotency_pending',
			uncertain: true,
		});
		await assert.rejects(execute({ ...request, fingerprint: 'other' }, effect), {
			status: 409,
			code: 'idempotency_conflict',
		});
	} finally {
		gate.resolve();
	}
	const reply = await first;
	assert.deepEqual(reply, { status: 200, body: { data: { submitted: true } } });
	now += day;
	assert.deepEqual(await execute(request, effect), reply);
	assert.equal(submissions, 1);
	now += 60_000;
	assert.deepEqual(await execute(request, effect), reply);
	assert.equal(submissions, 2);
});

test('request executor replays a stored uncertain upstream response beyond 24 hours', async t => {
	const file = database(t);
	const now = Date.now();
	const store = createAutomationStore(file, () => now);
	const reply = await createRequestExecutor(() => store, errorResponse)(
		request,
		() => {
			throw Object.assign(new Error('Sem confirmação.'), { status: 504 });
		}
	).finally(() => store.close());
	assert.deepEqual(reply, {
		status: 504,
		body: { error: 'Sem confirmação.', uncertain: true },
	});
	const reopened = createAutomationStore(file, () => now + 2 * day);
	t.after(() => reopened.close());
	assert.deepEqual(
		await createRequestExecutor(() => reopened, assert.fail)(request, assert.fail),
		reply
	);
});

test('a process killed after submission and before finish cannot resend on restart', async t => {
	const file = database(t);
	const receipt = path.join(path.dirname(file), 'simulated-submission.log');
	const child = spawnSync(
		process.execPath,
		[
			'-e',
			`
		const fs = require('node:fs');
		const [storePath, executorPath, file, receipt, request] = process.argv.slice(1);
		const store = require(storePath).createAutomationStore(file);
		const execute = require(executorPath).createRequestExecutor(
			() => ({ ...store, finish() { process.kill(process.pid, 'SIGKILL'); } }),
			error => { throw error; }
		);
		void execute(JSON.parse(request), () => {
			fs.appendFileSync(receipt, 'submitted\\n');
			return { submitted: true };
		});
	`,
			require.resolve('../dist/Services/Automate/store'),
			require.resolve('../dist/Services/Automate/execute'),
			file,
			receipt,
			JSON.stringify(request),
		],
		{ encoding: 'utf8', timeout: 5000 }
	);
	assert.ifError(child.error);
	assert.equal(child.signal, 'SIGKILL', child.stderr);
	assert.equal(readFileSync(receipt, 'utf8'), 'submitted\n');
	let now = Date.now();
	const store = createAutomationStore(file, () => now);
	t.after(() => store.close());
	const execute = createRequestExecutor(() => store, assert.fail);
	const mustNotSubmit = t.mock.fn();
	for (const advance of [0, 2 * day]) {
		now += advance;
		await assert.rejects(execute(request, mustNotSubmit), {
			status: 409,
			code: 'idempotency_uncertain',
			uncertain: true,
		});
	}
	assert.equal(mustNotSubmit.mock.callCount(), 0);
	assert.equal(readFileSync(receipt, 'utf8'), 'submitted\n');
});
