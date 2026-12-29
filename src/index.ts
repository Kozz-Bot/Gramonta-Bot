import './runtime-env';

// The signed workspace protocol and the pilot's token listener have different
// capabilities. Do not start services that depend on unsupported events.
if (process.env.KOZZ_TOKEN) require('./runtime-bot');
else require('./full-bot');
