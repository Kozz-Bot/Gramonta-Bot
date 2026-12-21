const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const settle = async () => {
	for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve));
};
const files = () => {
	const dir = path.resolve(__dirname, '../dist/Services/OwnerMCP/public');
	return {
		html: fs.readFileSync(
			path.join(dir, 'connect.html'),
			'utf8'
		),
		script: fs.readFileSync(
			path.join(dir, 'connect.js'),
			'utf8'
		),
	};
};
test('OAuth consent escapes client/chat data, sends exact selections with CSRF and never authorizes automatically', async t => {
	const { html, script } = files(),
		dom = new JSDOM(html, {
			url: 'https://gramont.digital/wpp/oauth/connect',
			runScripts: 'outside-only',
		}),
		{ window } = dom,
		d = window.document;
	t.after(() => window.close());
	const calls = [],
		attack = '<img src=x onerror=alert(1)>',
		errors = [];
	window.addEventListener('error', e => errors.push(e.error));
	window.fetch = async (url, options) => {
		const body = options.body ? JSON.parse(options.body) : undefined;
		calls.push({ url, body, options });
		let value;
		if (url.endsWith('/api/auth'))
			value = { authenticated: true, csrf: 'panel-csrf' };
		else if (url.endsWith('/oauth/request'))
			value = {
				clientName: attack,
				clientId: 'public-id',
				redirect: 'https://client.example/cb',
				requestedScopes: ['whatsapp.read', 'whatsapp.send'],
				csrf: 'oauth-csrf',
				expiresAt: Date.now() + 600000,
				pending: false,
			};
		else if (url.endsWith('/api/search'))
			value = { matches: [{ id: '22@lid', name: attack }] };
		else if (url.endsWith('/oauth/consent'))
			value = { command: '!ai agente ABCDEF123456', expiresAt: Date.now() + 600000 };
		else if (url.endsWith('/oauth/poll')) value = { pending: true };
		else throw Error('Unexpected route');
		return new Response(JSON.stringify(value));
	};
	window.eval(script);
	await settle();
	assert.equal(d.querySelector('#client-name').textContent, attack);
	assert.equal(d.querySelectorAll('img').length, 0);
	assert.equal(
		calls.some(c => c.url.endsWith('/oauth/consent')),
		false
	);
	d.querySelector('#query').value = 'test';
	d.querySelector('#search').click();
	await settle();
	assert.equal(d.querySelectorAll('#matches img').length, 0);
	d.querySelector('#matches button').click();
	d.querySelector('[value="whatsapp.send"]').checked = true;
	const button = d.querySelector('#consent button:not([type=button])');
	d.querySelector('#consent').dispatchEvent(
		new window.SubmitEvent('submit', {
			bubbles: true,
			cancelable: true,
			submitter: button,
		})
	);
	await settle();
	const consent = calls.find(c => c.url.endsWith('/oauth/consent'));
	assert.deepEqual(consent.body, {
		permissions: {
			scopes: ['whatsapp.read', 'whatsapp.send'],
			chats: ['22@lid'],
			commands: [],
		},
		days: 1,
	});
	assert.equal(consent.options.headers['X-CSRF-Token'], 'oauth-csrf');
	assert.equal(d.querySelector('#command').textContent, '!ai agente ABCDEF123456');
	assert.equal(d.querySelector('#phone').hidden, false);
	assert.ok(calls.every(c => !c.url.includes('ABCDEF123456')));
	assert.deepEqual(errors, []);
});

test('OAuth checkbox authorizes all current and future methods without requiring a typed list', async t => {
	const { html, script } = files(),
		dom = new JSDOM(html, {
			url: 'https://gramont.digital/wpp/oauth/connect',
			runScripts: 'outside-only',
		}),
		{ window } = dom,
		d = window.document;
	t.after(() => window.close());
	let consent;
	window.fetch = async (url, options) => {
		let value;
		if (url.endsWith('/api/auth'))
			value = { authenticated: true, csrf: 'panel-csrf' };
		else if (url.endsWith('/oauth/request'))
			value = {
				clientName: 'Agent',
				clientId: 'id',
				redirect: 'https://client.example/cb',
				requestedScopes: ['whatsapp.commands'],
				csrf: 'oauth-csrf',
				expiresAt: Date.now() + 600000,
				pending: false,
			};
		else if (url.endsWith('/oauth/consent')) {
			consent = JSON.parse(options.body);
			value = { command: '!ai agente ABCDEF123456' };
		} else if (url.endsWith('/oauth/poll')) value = { pending: true };
		else throw Error('Unexpected route');
		return new Response(JSON.stringify(value));
	};
	window.eval(script);
	await settle();
	const scope = d.querySelector('[value="whatsapp.commands"]');
	scope.checked = true;
	scope.dispatchEvent(new window.Event('change'));
	assert.equal(d.querySelector('#all-commands').checked, false);
	assert.equal(d.querySelector('#command-area').hidden, false);
	d.querySelector('#all-chats').click();
	d.querySelector('#all-commands').click();
	assert.equal(d.querySelector('#command-list').hidden, true);
	assert.equal(d.querySelector('#commands').value, '');
	d.querySelector('#consent').dispatchEvent(
		new window.SubmitEvent('submit', {
			bubbles: true,
			cancelable: true,
			submitter: d.querySelector('#consent button:not([type=button])'),
		})
	);
	await settle();
	assert.deepEqual(consent.permissions, {
		scopes: ['whatsapp.commands'],
		chats: ['*'],
		commands: ['*'],
	});
	assert.equal(consent.approvalMode, undefined);
});
