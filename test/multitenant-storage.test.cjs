const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const appBuild =
	process.env.KOZZ_TEST_APP_BUILD || path.resolve(__dirname, '../dist');
const zapoBuild =
	process.env.KOZZ_TEST_ZAPO_BUILD ||
	path.resolve(__dirname, '../../../framework/kozz-zapo/dist');

function start(cwd, namespace) {
	return fork(path.join(__dirname, 'fixtures/multitenant-worker.cjs'), [], {
		cwd,
		execArgv: [],
		env: {
			KOZZ_NAMESPACE: namespace,
			BOUNDARY_NAMESPACE: namespace,
			ZAPO_SESSION_ID: namespace,
			KOZZ_TEST_APP_BUILD: appBuild,
			KOZZ_TEST_ZAPO_BUILD: zapoBuild,
		},
	});
}

async function request(child, action, tokens = []) {
	const wait = new AbortController();
	try {
		const reply = once(child, 'message', { signal: wait.signal });
		const exit = once(child, 'exit', { signal: wait.signal }).then(
			([code, signal]) => {
				throw new Error(`Pilot exited before responding: ${code ?? signal}`);
			}
		);
		child.send({ action, tokens });
		const [{ result, error }] = await Promise.race([reply, exit]);
		if (error) throw new Error(error);
		return result;
	} finally {
		wait.abort();
	}
}

async function stop(child) {
	if (child.exitCode !== null || child.signalCode !== null) return;
	const stopped = once(child, 'exit');
	child.kill('SIGKILL');
	await stopped;
}

async function storageBytes(directory) {
	const entries = await fs.readdir(directory, {
		withFileTypes: true,
		recursive: true,
	});
	const sizes = await Promise.all(
		entries
			.filter(entry => entry.isFile())
			.map(
				async entry => (await fs.stat(path.join(entry.parentPath, entry.name))).size
			)
	);
	return sizes.reduce((total, size) => total + size, 0);
}

test(
	'separate pilot instances keep shared group IDs, local state and panel sessions isolated after restart',
	{ timeout: 15_000 },
	async t => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kozz-multitenant-'));
		const aDir = path.join(dir, 'a');
		const bDir = path.join(dir, 'b');
		await Promise.all([fs.mkdir(aDir), fs.mkdir(bDir)]);
		const instances = [];
		t.after(async () => {
			await Promise.all(instances.map(stop));
			await fs.rm(dir, { recursive: true, force: true });
		});
		let a = start(aDir, 'pilot-a');
		const b = start(bDir, 'pilot-b');
		instances.push(a, b);

		const initial = await request(a, 'inspect');
		assert.equal(initial.history, null);
		assert.equal(initial.media, null);
		assert.deepEqual(initial.memories, []);
		assert.deepEqual(initial.reminders, []);

		const tokens = await Promise.all([request(a, 'seed'), request(b, 'seed')]);
		async function verify(child, namespace, sessionVisibility) {
			const { startupMs, rssMiB, cpuMs, ...state } = await request(
				child,
				'inspect',
				tokens
			);
			assert.deepEqual(state, {
				history: namespace,
				media: namespace,
				reminders: [namespace],
				memories: [namespace],
				sessions: sessionVisibility,
			});
			return { startupMs, rssMiB, cpuMs };
		}
		const [aMetrics, bMetrics] = await Promise.all([
			verify(a, 'pilot-a', [true, false]),
			verify(b, 'pilot-b', [false, true]),
		]);
		aMetrics.storageBytes = await storageBytes(aDir);
		bMetrics.storageBytes = await storageBytes(bDir);
		await stop(a);
		await verify(b, 'pilot-b', [false, true]);
		a = start(aDir, 'pilot-a');
		instances.push(a);
		await verify(a, 'pilot-a', [true, false]);
		t.diagnostic(
			`Synthetic workers: ${JSON.stringify({ a: aMetrics, b: bMetrics })}`
		);
	}
);
