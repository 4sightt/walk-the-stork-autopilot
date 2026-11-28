(() => {
  'use strict';

  const key = 'storkLatestFocusTrace';
  const limit = 128;
  const pageTypes = new Set(['window.blur', 'window.focus', 'document.visibilitychange', 'page.stopped']);

  function documentState(input) {
    return {
      hasFocus: input?.hasFocus === true,
      visibility: typeof input?.visibility === 'string' ? input.visibility.slice(0, 20) : 'unknown'
    };
  }

  function create(storage, now = Date.now) {
    let latest, saving = false, dirty = false;

    async function persist() {
      if (saving) return;
      saving = true;
      while (dirty) {
        dirty = false;
        const snapshot = { ...latest, events: latest.events.slice() };
        await storage.set({ [key]: snapshot }).catch(() => {});
      }
      saving = false;
    }

    function record(sessionId, type, details = {}, at) {
      if (latest?.sessionId !== sessionId) return;
      const receivedAt = now();
      const event = { sequence: ++latest.sequence, at: Number.isFinite(at) ? at : receivedAt,
        receivedAt, type, ...details };
      if (latest.events.length === limit) {
        latest.events.splice(1, 1); // Preserve the initial page state.
        latest.dropped++;
      }
      latest.events.push(event);
      dirty = true;
      void persist();
    }

    function start(sessionId, tabId, state) {
      latest = { runId: sessionId + ':1', sessionId, tabId, sequence: 0, dropped: 0, events: [] };
      record(sessionId, 'page.start', documentState(state), state.at);
    }

    function page(sessionId, tabId, event) {
      if (latest?.tabId !== tabId || !pageTypes.has(event?.type)) return;
      record(sessionId, event.type, documentState(event), event.at);
    }

    async function read(sessionId, tabId) {
      const trace = latest ?? (await storage.get(key))[key];
      return trace?.tabId === tabId && (!sessionId || trace.sessionId === sessionId) ? trace : null;
    }

    return { start, record, page, read };
  }

  globalThis.__storkAutopilotFocusTrace = { create };
})();
