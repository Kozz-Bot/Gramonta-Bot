import './runtime-env';

// Runtime hosts the module, not the legacy management panel.
if (process.env.KOZZ_TOKEN) require('./runtime-bot');
else require('./full-bot');
