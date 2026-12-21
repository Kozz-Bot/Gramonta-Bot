const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const sharp = require('sharp');
const build = process.env.KOZZ_TEST_APP_BUILD || path.resolve(__dirname, '../dist');
const { createOwnerPanelApp } = require(
	path.join(build, 'Services/OwnerPanel/server')
);
const { createStatusProviders } = require(
	path.join(build, 'Services/PeriodicStatus/config')
);
const run = promisify(execFile);

test('the dashboard manages media in the selected worker directory using account access', async t => {
	const cwd = process.cwd();
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kozz-command-media-'));
	process.chdir(dir);
	const server = createOwnerPanelApp().listen(0, '127.0.0.1');
	t.after(async () => {
		if (server.listening) await new Promise(resolve => server.close(resolve));
		process.chdir(cwd);
		await fs.rm(dir, { recursive: true, force: true });
	});
	await once(server, 'listening');
	const host = `127.0.0.1:${server.address().port}`;
	const origin = `https://${host}`;
	const request = (
		route,
		method = 'GET',
		cookie = '',
		body,
		requestOrigin = origin
	) =>
		fetch(`http://${host}/conta/api${route}`, {
			method,
			headers: {
				Cookie: cookie,
				Origin: requestOrigin,
				'Content-Type': Buffer.isBuffer(body)
					? 'application/octet-stream'
					: 'application/json',
			},
			body:
				Buffer.isBuffer(body) || body === undefined ? body : JSON.stringify(body),
		});
	async function account(email) {
		const registration = await request('/register', 'POST', '', {
			email,
			password: 'test account password',
		});
		assert.equal(registration.status, 201);
		return registration.headers.get('set-cookie').split(';')[0];
	}
	async function instance(cookie, number) {
		const response = await request('/activations', 'POST', cookie, { number });
		assert.ok(response.ok);
		return (await response.json()).activation.id;
	}
	const owner = await account('media@example.invalid');
	const stranger = await account('other@example.invalid');
	const id = await instance(owner, '+5511000000123');
	const otherId = await instance(owner, '+5511000000124');
	const endpoint = id => `/activations/${id}/automate/media`;
	const media = endpoint(id);
	const tagged = `${media}/antitodos-tagged`;
	const saved = path.join(
		dir,
		'.runtime/tenant-activation/pairing',
		id,
		'bot/media/saved'
	);
	const png = await sharp({
		create: { width: 20, height: 20, channels: 3, background: '#20bc76' },
	})
		.png()
		.toBuffer();
	const list = async (instanceId = id) =>
		(await (await request(endpoint(instanceId), 'GET', owner)).json()).slots;
	const initial = await list();
	assert.equal(initial.length, 11);
	assert.equal(initial.filter(slot => slot.command === 'autostatus').length, 8);
	assert.ok(initial.every(slot => !slot.configured && !('filename' in slot)));
	assert.equal((await request(tagged)).status, 401);
	assert.equal((await request(media, 'GET', stranger)).status, 404);
	assert.equal((await request(tagged, 'PUT', stranger, png)).status, 404);
	assert.equal(
		(await request(tagged, 'PUT', owner, png, 'https://other.example')).status,
		403
	);
	assert.equal(
		(await request(`${media}/arbitrary-file`, 'PUT', owner, png)).status,
		404
	);
	assert.equal(
		(await request(tagged, 'PUT', owner, Buffer.alloc(8 * 1024 ** 2 + 1))).status,
		413
	);
	const uploaded = await request(tagged, 'PUT', owner, png);
	assert.equal(uploaded.status, 200);
	assert.deepEqual(await uploaded.json(), { configured: true });
	const sticker = await fs.readFile(path.join(saved, 'tagged.webp'));
	const { format, width, height } = await sharp(sticker).metadata();
	assert.deepEqual(
		{ format, width, height },
		{ format: 'webp', width: 512, height: 512 }
	);
	assert.equal(
		(await request(tagged, 'PUT', owner, Buffer.from('invalid file'))).status,
		422
	);
	assert.equal((await request(tagged, 'DELETE', stranger)).status, 404);
	const preview = await request(tagged, 'GET', owner);
	assert.equal(preview.headers.get('content-type'), 'image/webp');
	assert.equal(preview.headers.get('cache-control'), 'no-store');
	assert.deepEqual(Buffer.from(await preview.arrayBuffer()), sticker);
	assert.ok((await list(otherId)).every(slot => !slot.configured));

	const legacy = path.join(saved, 'entregue_a_gnose.jpeg');
	await sharp(png).jpeg().toFile(legacy);
	assert.ok((await list()).find(slot => slot.id === 'wordle-loss').configured);
	const loss = `${media}/wordle-loss`;
	assert.equal(
		(await request(loss, 'GET', owner)).headers.get('content-type'),
		'image/jpeg'
	);
	assert.ok((await request(loss, 'PUT', owner, png)).ok);
	assert.equal(
		(await request(loss, 'GET', owner)).headers.get('content-type'),
		'image/webp'
	);
	assert.deepEqual(await (await request(loss, 'DELETE', owner)).json(), {
		configured: false,
	});
	assert.equal((await request(loss, 'GET', owner)).status, 404);

	await run('ffmpeg', [
		'-v',
		'error',
		'-f',
		'lavfi',
		'-i',
		'color=c=red:s=32x32:r=10',
		'-t',
		'1',
		'-c:v',
		'libx264',
		'-threads',
		'1',
		'sample.mp4',
	]);
	const video = await fs.readFile('sample.mp4');
	const videoSlot = `${media}/everyday-midnight`;
	assert.equal((await request(videoSlot, 'PUT', owner, png)).status, 422);
	assert.ok((await request(videoSlot, 'PUT', owner, video)).ok);
	const providers = createStatusProviders(path.join(saved, 'periodic'));
	const status = await providers.get('everyday-midnight')();
	assert.equal(status.media.duration, 1);
	assert.deepEqual(Buffer.from(status.media.data, 'base64'), video);
	const partial = await fetch(`http://${host}/conta/api${videoSlot}`, {
		headers: { Cookie: owner, Range: 'bytes=0-15' },
	});
	assert.equal(partial.status, 206);
	assert.deepEqual(Buffer.from(await partial.arrayBuffer()), video.subarray(0, 16));
});
