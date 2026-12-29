// A transport acknowledgement alone is insufficient for a command.
export function actionStatus(value: unknown) {
	const receipt = value as
		{ success?: boolean; invoked?: boolean; status?: string } | undefined;
	if (
		receipt?.success === false ||
		receipt?.status === 'uncertain' ||
		(receipt?.invoked !== undefined &&
			(!receipt.invoked || receipt.success !== true))
	)
		return 'failed_or_unknown';
	return 'completed';
}
