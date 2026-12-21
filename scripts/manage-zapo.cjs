const { createActivationStore } = require('../dist/Services/TenantActivation/store');
const {
	createZapoManager,
} = require('../dist/Services/TenantActivation/zapo-manager');

async function main() {
	const [operation, id] = process.argv.slice(2);
	const store = createActivationStore();
	const manager = createZapoManager(store);
	try {
		if (operation === 'adopt')
			console.log(JSON.stringify(await manager.adoptExisting()));
		else if (operation === 'status')
			console.log(JSON.stringify(await manager.list()));
		else if (operation === 'restart' && id) {
			await manager.restart(id);
			console.log('Reinício solicitado ao PM2.');
		} else {
			throw new Error('Use adopt, status ou restart NOME.');
		}
	} finally {
		store.close();
	}
}

main().catch(() => {
	console.error(
		'A operação de gestão do ZAPO não foi concluída. Confira a sessão, a ativação e o PM2.'
	);
	process.exitCode = 1;
});
