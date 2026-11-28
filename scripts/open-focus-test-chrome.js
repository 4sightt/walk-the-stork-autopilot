'use strict';

// Launch a fresh test profile. The operator starts the run and controls focus.
const { spawn } = require('node:child_process');
const path = require('node:path');

const check = process.argv.includes('--check');
const extension = path.resolve(__dirname, '..');
const profile = path.join(path.dirname(extension), 'chrome-profile');
const game = 'https://waflash.org/2825';
const chrome = path.join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe');
const child = spawn(chrome, [
  '--user-data-dir=' + profile, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
  ...(check ? ['--headless=new'] : []),
  '--no-first-run', '--no-default-browser-check', 'about:blank'
], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const pending = new Map();
let contextListener;
let nextId = 0, incoming = '';
child.on('error', error => console.error(error.message));
child.stdio[3].on('error', () => {});
child.stdio[4].setEncoding('utf8').on('data', text => {
  incoming += text;
  let end;
  while ((end = incoming.indexOf('\0')) !== -1) {
    const response = JSON.parse(incoming.slice(0, end));
    incoming = incoming.slice(end + 1);
    pending.get(response.id)?.(response);
    if (response.method === 'Runtime.executionContextCreated') contextListener?.(response);
  }
});

function call(method, params = {}, sessionId, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(method + ' timed out'));
    }, timeoutMs);
    pending.set(id, response => {
      clearTimeout(timer);
      pending.delete(id);
      if (response.error) reject(new Error(method + ': ' + response.error.message));
      else resolve(response.result);
    });
    child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
}

function gameContext(sessionId) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      contextListener = undefined;
      reject(new Error('The game document context did not appear'));
    }, 25000);
    contextListener = event => {
      const context = event.params.context;
      if (event.sessionId !== sessionId || !context.auxData?.isDefault ||
          context.origin !== new URL(game).origin) return;
      clearTimeout(timer);
      contextListener = undefined;
      resolve(context.id);
    };
  });
}

async function open() {
  const { product } = await call('Browser.getVersion');
  const { extensions } = await call('Extensions.getExtensions');
  if (!extensions.some(item => item.enabled && item.path.toLowerCase() === extension.toLowerCase())) {
    await call('Extensions.loadUnpacked', { path: extension });
  }
  const { targetInfos } = await call('Target.getTargets');
  const blank = targetInfos.find(target => target.type === 'page' && target.url === 'about:blank');
  if (!blank) throw new Error('The isolated Chrome did not start with a blank tab');
  const { sessionId } = await call('Target.attachToTarget', { targetId: blank.targetId, flatten: true });
  try {
    await call('Runtime.enable', {}, sessionId);
    const [contextId] = await Promise.all([
      gameContext(sessionId),
      call('Page.navigate', { url: game }, sessionId).then(navigation => {
        if (navigation.errorText) throw new Error(navigation.errorText);
      })
    ]);
    const visible = await call('Runtime.evaluate', {
      expression: `new Promise(resolve => {
        const present = () => !!document.getElementById('stork-autopilot-panel');
        if (present()) return resolve(true);
        const observer = new MutationObserver(() => {
          if (present()) { observer.disconnect(); resolve(true); }
        });
        observer.observe(document, { childList: true, subtree: true });
        setTimeout(() => { observer.disconnect(); resolve(present()); }, 25000);
      })`,
      contextId, awaitPromise: true, returnByValue: true
    }, sessionId, 30000);
    if (visible.result?.value !== true) throw new Error('The test panel did not appear');
    console.log(product + ' · focus test panel ready · start the run manually');
  } finally {
    await call('Target.detachFromTarget', { sessionId }).catch(() => {});
  }
  if (check) await call('Browser.close');
}

open().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
  void call('Browser.close').catch(() => {});
});
