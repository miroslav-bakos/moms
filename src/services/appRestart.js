'use strict';
const fs = require('node:fs');

function modeFor(runtime = process, existsSync = fs.existsSync) {
  if (runtime.connected && typeof runtime.send === 'function') return 'desktop';
  if (existsSync('/.dockerenv') || existsSync('/run/.containerenv') || runtime.env?.MOMS_RESTART_MANAGER === 'true') return 'container';
  return null;
}

function schedule(mode, response, runtime = process, defer = setTimeout) {
  if (!['desktop', 'container'].includes(mode)) throw new Error('Unsupported restart mode.');
  response.status(202).set('Cache-Control', 'no-store').json({ ok: true, restarting: true });
  response.once('finish', () => {
    const timer = defer(() => {
      if (mode === 'desktop') {
        runtime.send({ type: 'moms-restart' }, error => {
          if (error) runtime.kill(runtime.pid, 'SIGTERM');
        });
      } else runtime.kill(runtime.pid, 'SIGTERM');
    }, 150);
    timer.unref?.();
  });
}

module.exports = { modeFor, schedule };
