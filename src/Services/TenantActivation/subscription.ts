// The v3 store and paired workers require a finite millisecond deadline.
// Reserve the maximum JS Date for owner grants. Never render it as a renewal.
export const COMPLIMENTARY_ACCESS = 8_640_000_000_000_000;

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
