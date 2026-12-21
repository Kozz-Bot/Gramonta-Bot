export class AutomationError extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly code: string,
		readonly uncertain = false,
		readonly operationId?: string
	) {
		super(message);
	}
}
