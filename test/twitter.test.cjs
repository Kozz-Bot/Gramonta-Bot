const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
	normalizeSocialUrl,
	SocialVideoError: TwitterError,
} = require('../dist/Services/SocialVideo/urls');
const { downloadSocialVideo } = require('../dist/Services/SocialVideo/download');
const normalizeTweetUrl = value => normalizeSocialUrl(value, 'twitter');
const downloadTwitterVideo = value => downloadSocialVideo(value, 'twitter');

test('accepts tweet links and removes tracking parameters', () => {
	for (const input of [
		'https://x.com/test/status/123?s=20',
		'https://mobile.twitter.com/test/status/123/video/1',
		'https://twitter.com/i/web/status/123',
	]) {
		assert.equal(normalizeTweetUrl(input), 'https://twitter.com/i/status/123');
	}
});
test('rejects other hosts, credentials, profiles and extra arguments before downloading', async () => {
	for (const input of [
		'',
		'file:///etc/passwd',
		'https://x.com.evil.com/test/status/123',
		'https://x.com@localhost/test/status/123',
		'http://x.com/test/status/123',
		'https://x.com/test',
		'https://x.com/test/status/123 extra',
	]) {
		assert.throws(() => normalizeTweetUrl(input), TwitterError);
		await assert.rejects(downloadTwitterVideo(input), TwitterError);
	}
});

const { downloadHarness } = require('./helpers/download-harness.cjs');

test('only audio and video are exposed for downloads in Connect and chat AI', () => {
	const {
		tenantCommands,
	} = require('../dist/Services/TenantActivation/tenant-catalogue');
	const { chatMethodAllowed } = require('../dist/Services/ChatCommands/policy');
	for (const command of ['yt', 'tw', 'ig', 'fb', 'tt', 'audio', 'video']) {
		const enabled = ['audio', 'video'].includes(command);
		assert.equal(tenantCommands.includes(command), enabled, command);
		assert.equal(chatMethodAllowed(command, 'default'), enabled, command);
	}
});

test('audio and video handle social links directly and by quote without migration notices', async () => {
	const calls = [];
	const h = downloadHarness(async (query, mode) => {
		calls.push([query, mode]);
		return {
			data: Buffer.from('test'),
			mimeType: mode === 'audio' ? 'audio/ogg' : 'video/mp4',
			duration: 2,
		};
	});
	for (const mode of ['audio', 'video']) {
		const method = h.generic(mode).fallback;
		for (const link of [
			'https://x.com/test/status/123',
			'https://www.instagram.com/reel/AbCd/',
			'https://www.facebook.com/share/v/aBc/',
			'https://vt.tiktok.com/AbCd/',
			'https://youtu.be/aBcdEfGhIJK',
		]) {
			for (const quoted of [false, true]) {
				const replies = [],
					media = [];
				const text = quoted ? '' : link;
				await method({
					message: {
						body: '!' + mode + ' ' + text,
						from: 'a',
						boundaryId: 'b',
						quotedMessage: quoted ? { body: link } : undefined,
					},
					rawCommand: {
						query: text.toLowerCase(),
						immediateArg: text.toLowerCase(),
					},
					reply: Object.assign(v => replies.push(String(v)), {
						withMedia: m => media.push(m),
					}),
				});
				assert.deepEqual(calls.at(-1), [link, mode]);
				assert.equal(media.length, 1);
				assert.equal(replies.length, 1);
				assert.doesNotMatch(replies[0], /será removido|aposentado/);
			}
		}
	}
	assert.equal(calls.length, 20);
});
