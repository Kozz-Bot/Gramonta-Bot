const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { parse } = require('../../../framework/kozz-gw/dist/Parser');
const { originalCommandQuery } = require('../dist/Utils/commandText');

const request = body => ({
	message: { body },
	rawCommand: parse(
		body
			.toLowerCase()
			.normalize('NFKD')
			.replace(/[\u0300-\u036f]/g, '')
	).result,
});
const load = (name, starter, mocks = {}) => {
	const file = path.resolve(__dirname, `../dist/Handlers/${name}/index.js`);
	const localRequire = createRequire(file),
		exports = {};
	vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
		exports,
		process,
		Buffer,
		URL,
		console,
		require: dependency =>
			dependency === 'kozz-module-maker'
				? {
						createMethod: (name, func, args = {}) => ({ [name]: { func, args } }),
						createModule: config => ({
							resources: { upsertResource: () => config },
						}),
					}
				: Object.hasOwn(mocks, dependency)
					? mocks[dependency]
					: localRequire(dependency),
	});
	return exports[starter]().commands.methods;
};

test('original command arguments preserve signed URLs, subcommands, whitespace and synthetic fallbacks', () => {
	const link = 'https://example.com/PhotoAbC.png?Token=XyZ&sig=A%2Fb--C';
	assert.equal(
		originalCommandQuery(request(`!yt video ${link}`), 'yt', 'video'),
		link
	);
	assert.equal(
		originalCommandQuery(request(`/YT SONG\n${link}`), 'yt', 'song'),
		link
	);
	assert.equal(originalCommandQuery(request(`!fb ${link}`), 'fb'), link);
	assert.equal(originalCommandQuery(request('!yt song'), 'yt', 'song'), '');
	assert.equal(
		originalCommandQuery(
			{
				message: { body: '!ai outro pedido https://other.example/Wrong' },
				rawCommand: { immediateArg: link },
			},
			'yt',
			'video'
		),
		link
	);
	assert.equal(
		originalCommandQuery(
			{
				message: { body: `!s from-link ${link}` },
				rawCommand: { immediateArg: 'structured' },
			},
			'yt',
			'video'
		),
		'structured'
	);
});

test('accented commands preserve original links through parsing and the actual download handlers', async () => {
	const { downloadHarness } = require('./helpers/download-harness.cjs');
	const calls = [];
	const harness = downloadHarness(async (query, mode) => {
		calls.push([query, mode]);
		return { data: Buffer.from('media'), duration: 2, mimeType: 'video/mp4' };
	});
	const link = 'https://vt.tiktok.com/ZSpAmH2UQ/?Token=XyZ&sig=A%2Fb--C';
	for (const [spelling, mode] of [
		['!vídeo', 'video'],
		['/VÍDEO', 'video'],
		['!vi\u0301deo', 'video'],
		['!áudio', 'audio'],
		['/ÁUDIO', 'audio'],
	]) {
		for (const prefix of ['', 'tt ']) {
			const r = request(`${spelling} ${prefix}${link}`);
			const sent = [];
			r.message.from = 'user';
			r.message.boundaryId = 'origin';
			r.reply = () => {};
			r.reply.withMedia = media => sent.push(media);
			await harness.generic(mode).fallback(r);
			assert.deepEqual(calls.at(-1), [link, mode]);
			assert.equal(sent.length, 1);
		}
	}
	assert.equal(
		originalCommandQuery(request(`!YT VÍDEO ${link}`), 'yt', 'video'),
		link
	);
	assert.equal(
		originalCommandQuery(request('!áudio Música Árvore'), 'audio'),
		'Música Árvore'
	);
});

test('sticker from-link preserves path case and signed query parameters in the actual media payload', async () => {
	const methods = load('Sticker', 'startStickerHandler', {
		'../../../dist/API/QuoteApi': {},
	});
	const media = [],
		replies = [];
	const reply = text => replies.push(text);
	reply.withSticker = value => media.push(value);
	const link = 'https://example.com/PhotoAbC.png?Token=XyZ&sig=A%2Fb--C';
	await methods['from-link'].func({ ...request(`!s from-link ${link}`), reply });
	assert.equal(media[0].data, link);
	assert.equal(media[0].transportType, 'url');
	await methods['from-link'].func({ ...request('!s from-link'), reply });
	await methods['from-link'].func({ ...request('!s from-link invalid'), reply });
	assert.equal(media.length, 1);
	assert.equal(replies.length, 2);
});
