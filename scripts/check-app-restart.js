'use strict';
const assert = require('node:assert/strict');
const { modeFor, schedule } = require('../src/services/appRestart');

assert.equal(modeFor({ connected: true, send() {} }, () => false), 'desktop');
assert.equal(modeFor({ connected: false, env: {} }, path => path === '/.dockerenv'), 'container');
assert.equal(modeFor({ connected: false, env: {} }, () => false), null);

function responseRecorder() {
  const listeners = {};
  return {
    listeners, statusCode: null, headers: {}, body: null,
    status(code) { this.statusCode = code; return this; },
    set(key, value) { this.headers[key] = value; return this; },
    json(value) { this.body = value; return this; },
    once(event, callback) { listeners[event] = callback; return this; }
  };
}

let deferred;
const desktop = responseRecorder();
const sent = [];
const desktopProcess = { pid: 42, send(message, callback) { sent.push(message); callback(null); }, kill() { assert.fail('Desktop restart should use its supervisor IPC'); } };
schedule('desktop', desktop, desktopProcess, fn => { deferred = fn; return { unref() {} }; });
assert.equal(desktop.statusCode, 202);
assert.deepEqual(desktop.body, { ok: true, restarting: true });
desktop.listeners.finish();
deferred();
assert.deepEqual(sent, [{ type: 'moms-restart' }]);

const container = responseRecorder();
const signals = [];
schedule('container', container, { pid: 7, kill(pid, signal) { signals.push([pid, signal]); } }, fn => { deferred = fn; return { unref() {} }; });
container.listeners.finish();
deferred();
assert.deepEqual(signals, [[7, 'SIGTERM']]);
console.log('App restart supervisor and container paths passed.');
