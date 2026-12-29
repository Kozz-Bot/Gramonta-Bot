import { rights } from './subscription';
import { workerAccess } from './worker-access';
import type { UseFn } from 'kozz-module-maker/dist/Instance/Common';

export const hasPaidAi = (
	aiEnabled: boolean,
	paidThrough: number | null,
	now = Date.now()
) => rights({ aiEnabled, paidThrough }, now).ai;

let worker: ReturnType<typeof workerAccess> | undefined;
export function startWorkerAccess() {
	worker = workerAccess(process.env);
	return worker;
}

export const accountAiStatus = (
	activation: {
		aiEnabled: boolean;
		status: 'pending' | 'approved';
		paidThrough: number | null;
	} | null,
	now = Date.now()
) => {
	if (!activation?.aiEnabled) return 'not_included';
	if (activation.status === 'pending') return 'pending';
	return hasPaidAi(activation.aiEnabled, activation.paidThrough, now)
		? 'active'
		: 'expired';
};

export const tenantAiAllowed = (env = process.env, now = Date.now()) => {
	if (!env.KOZZ_TENANT_ID && !env.KOZZ_TOKEN) return true;
	if (worker && env === process.env) return worker.allowed(now, true);
	return hasPaidAi(
		env.KOZZ_TENANT_AI_ENABLED === 'true',
		Number(env.KOZZ_TENANT_PAID_THROUGH),
		now
	);
};

export const useTenantAiEntitlement: UseFn = command => {
	if (!tenantAiAllowed()) {
		command.namedArgs ??= {};
		command.namedArgs.abort = true;
	}
	return command;
};
