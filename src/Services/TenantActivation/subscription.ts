type Subscription = {
	status?: 'pending' | 'approved';
	paidThrough?: number | null;
	aiEnabled?: boolean;
	archivedAt?: number | null;
	revision?: number;
};

export function rights(
	record: Subscription | null | undefined,
	now: number,
	revision?: number
) {
	const active =
		!!record &&
		record.status !== 'pending' &&
		record.archivedAt == null &&
		Number.isSafeInteger(record.paidThrough) &&
		record.paidThrough! > now &&
		(revision === undefined || record.revision === revision);
	const ai = active && record?.aiEnabled === true;
	return {
		whatsapp: active,
		automate: active,
		events: active,
		ai,
		assistant: ai,
		mcp: ai,
		routines: ai,
	};
}
