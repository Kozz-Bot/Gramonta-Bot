'use strict';

const get = id => document.getElementById(id);
const form = get('access-form');
const submit = get('access-submit');
const toggle = get('toggle-access');
let registering = false;

function feedback(message = '') {
	const element = get('feedback');
	element.textContent = message;
	element.toggleAttribute('data-error', Boolean(message));
}

function openDashboard() {
	const next = new URLSearchParams(location.search).get('voltar');
	let destination = '/wpp/conta/';
	if (next === '/wpp/proprietario/' || next === '/wpp/gestao/') {
		destination = next;
	} else if (next?.startsWith(destination)) {
		const parsed = new URL(next, location.origin);
		if (
			parsed.origin === location.origin &&
			parsed.pathname.startsWith(destination) &&
			!/^\/wpp\/conta\/api(?:\/|$)/.test(parsed.pathname)
		)
			destination = parsed.pathname + parsed.search;
	}
	location.replace(destination);
}

toggle.addEventListener('click', () => {
	registering = !registering;
	get('access-title').textContent = registering
		? 'Crie sua conta'
		: 'Entre na sua conta';
	submit.textContent = registering ? 'Criar conta' : 'Entrar na minha conta';
	toggle.textContent = registering ? 'Já tenho conta' : 'Criar conta';
	get('password-hint').hidden = !registering;
	form.elements.password.autocomplete = registering
		? 'new-password'
		: 'current-password';
	feedback();
});

form.addEventListener('submit', async event => {
	event.preventDefault();
	if (submit.disabled) return;
	submit.disabled = true;
	toggle.disabled = true;
	feedback();
	try {
		const response = await fetch(
			`/wpp/conta/api/${registering ? 'register' : 'login'}`,
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
				body: JSON.stringify(Object.fromEntries(new FormData(form))),
				cache: 'no-store',
			}
		);
		if (!response.ok) {
			const data = await response.json().catch(() => ({}));
			throw new Error(data.error || 'Não foi possível entrar. Tente novamente.');
		}
		form.reset();
		openDashboard();
	} catch (error) {
		feedback(error.message);
	} finally {
		submit.disabled = false;
		toggle.disabled = false;
	}
});

async function load() {
	try {
		const response = await fetch('/wpp/conta/api/session', { cache: 'no-store' });
		if (response.ok) return openDashboard();
		if (response.status !== 401) feedback('Não foi possível consultar sua sessão.');
	} catch {
		feedback('Não foi possível consultar sua sessão.');
	}
	get('access').hidden = false;
}

void load();
