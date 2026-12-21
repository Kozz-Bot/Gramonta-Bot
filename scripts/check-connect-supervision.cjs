// Read-only Linux checks. Never start PM2 to inspect a missing supervisor.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const {
	verifySupervisor,
} = require('../dist/Services/TenantActivation/pm2-supervisor');
const {
	assertConnectInventory,
	invokePm2,
} = require('../dist/Services/TenantActivation/pm2');

function sessionLocked(pid, directory) {
	const root = '/proc/' + pid;
	const cwd = fs.realpathSync(directory);
	const inode = fs.statSync(cwd).ino;
	// The PID in /proc/locks can belong to the short-lived flock helper.
	return fs.readdirSync(root + '/fd').some(fd => {
		try {
			if (fs.readlinkSync(root + '/fd/' + fd) !== cwd) return false;
			return fs
				.readFileSync(root + '/fdinfo/' + fd, 'utf8')
				.split('\n')
				.some(
					line =>
						line.startsWith('lock:') &&
						line.includes('FLOCK') &&
						line.includes('WRITE') &&
						line.includes(':' + inode + ' ')
				);
		} catch {
			return false;
		}
	});
}

function check(ok, label) {
	console.log((ok ? 'OK ' : 'ALERTA Falha na verificação de ') + label);
	if (!ok) process.exitCode = 1;
}

function checkInventory(items, saved) {
	assertConnectInventory(items);
	check(
		new Set(items.map(p => p.name)).size === items.length,
		'Nomes de processos únicos'
	);
	const fixed = new Set(saved.map(p => p.name));
	const extras = items.filter(p => !fixed.has(p.name));
	check(
		saved.length > 0 &&
			fixed.size === saved.length &&
			saved.every(p =>
				items.some(
					x =>
						x.name === p.name &&
						x.pm2_env.pm_cwd === p.pm_cwd &&
						x.pm2_env.pm_exec_path === p.pm_exec_path &&
						x.pm2_env.status === p.status
				)
			),
		'Inventário persistido corresponde aos serviços fixos (' + saved.length + ')'
	);
	const bots = extras.filter(p => p.name.startsWith('kozz-bot-'));
	check(
		extras.length === 2 * bots.length &&
			bots.every(
				bot =>
					bot.pm2_env.status === 'online' &&
					extras.some(
						z =>
							z.name === bot.name.replace('kozz-bot-', 'kozz-zapo-') &&
							z.pm2_env.status === 'online' &&
							path.dirname(bot.pm2_env.pm_cwd) === z.pm2_env.pm_cwd
					)
			),
		'Pares dinâmicos online e sem processos avulsos (' + bots.length + ')'
	);
	const connectors = items.filter(
		x =>
			x.pm2_env.status === 'online' &&
			(['kozz-zapo', 'machine-ai-zapo'].includes(x.name) ||
				x.name.startsWith('kozz-zapo-'))
	);
	check(
		connectors.length > 0 &&
			connectors.every(p => sessionLocked(p.pid, p.pm2_env.pm_cwd)),
		'Travas dos conectores ativos (' + connectors.length + ')'
	);
}

async function main() {
	const pid = await verifySupervisor();
	const unit = 'pm2-github-runner.service';
	const show = execFileSync(
		'systemctl',
		['show', unit, '-p', 'ActiveState', '-p', 'MainPID'],
		{ encoding: 'utf8' }
	);
	check(
		show.split('\n').includes('ActiveState=active') &&
			show.split('\n').includes('MainPID=' + pid) &&
			fs
				.readFileSync('/proc/' + pid + '/cgroup', 'utf8')
				.includes('/' + unit + '\n'),
		'Daemon vinculado à unidade systemd'
	);
	const home = process.env.PM2_HOME || path.join(os.homedir(), '.pm2');
	const saved = JSON.parse(fs.readFileSync(path.join(home, 'dump.pm2'), 'utf8'));
	const items = JSON.parse((await invokePm2(['jlist'])).stdout);
	if ((await verifySupervisor()) !== pid) throw Error();
	checkInventory(items, saved);
}

main().catch(() => {
	console.error(
		'ALERTA Verificação interrompida. Confira o supervisor, os sockets e o inventário pelo sistema operacional.'
	);
	process.exitCode = 2;
});
