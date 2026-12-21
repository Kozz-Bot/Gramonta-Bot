const path = require('node:path');
const fs = require('node:fs');
const { randomBytes } = require('node:crypto');

function writeOwnerBoundaryKey() {
	const directory = path.resolve('.runtime/owner-panel');
	fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
	const key = randomBytes(32);
	fs.writeFileSync(path.join(directory, 'boundary.key'), key, { mode: 0o600 });
	return key;
}

function configureOwnerAccount(cookie, appBuild = path.resolve(__dirname, '../../dist')) {
	const { createAccountStore } = require(path.join(appBuild, 'Services/TenantActivation/accounts'));
	const accounts = createAccountStore();
	try {
		const account = accounts.getSession(cookie.split('=')[1]);
		process.env.WPP_OWNER_ACCOUNT_ID = account.id;
		return account;
	} finally {
		accounts.close();
	}
}

module.exports = { configureOwnerAccount, writeOwnerBoundaryKey };
