import { acquire } from './local';

type Tasks = {
	assistant: { recoverRoutines(): void; tickRoutines(): Promise<void> };
	processPairingQueue(): Promise<void>;
};

export function startScheduler(tasks: Tasks, interval = 15000) {
	const release = acquire('scheduler');
	try {
		tasks.assistant.recoverRoutines();
	} catch (error) {
		release();
		throw error;
	}
	let stopping = false;
	const running = new Map<string, Promise<void>>();
	const run = (name: string, action: () => Promise<void>) => {
		if (stopping || running.has(name)) return;
		const task = Promise.resolve()
			.then(action)
			.catch(() => {
				console.warn('[Connect] Falha no ciclo de ' + name);
			})
			.finally(() => running.delete(name));
		running.set(name, task);
	};
	function tick() {
		run('rotinas', () => tasks.assistant.tickRoutines());
		run('pareamento', () => tasks.processPairingQueue());
	}
	const timer = setInterval(tick, interval);
	tick();
	return async (drain?: Promise<unknown>) => {
		if (stopping) return;
		stopping = true;
		clearInterval(timer);
		await Promise.all([...running.values(), drain]);
		release();
	};
}
