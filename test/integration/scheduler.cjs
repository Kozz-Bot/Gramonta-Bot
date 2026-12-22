const { startScheduler } = require('../../dist/Services/OwnerPanel/scheduler');
const { createRoutines } = require('../../dist/Services/TenantAI/routines');
const db = createRoutines('routines.sqlite', async key => {
	process.send({ key });
	await new Promise(resolve => process.once('message', resolve));
	return 'done';
});
try {
	const stop = startScheduler(
		{
			assistant: { recoverRoutines: db.recover, tickRoutines: db.tick },
			async processPairingQueue() {},
		},
		50
	);
	process.on('message', async msg => {
		if (msg === 'stop') {
			await stop();
			db.close();
			process.exit(0);
		}
	});
	process.send('active');
} catch (error) {
	if (error.errcode !== 5) throw error;
	db.close();
	process.send('busy', () => process.exit(0));
}
