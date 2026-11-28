(() => {
  'use strict';

  const prefix = 'stork-run:';
  const columns = [
    'runId', 'sessionId', 'round', 'extensionVersion', 'controllerVersion', 'mode',
    'startedAt', 'endedAt', 'durationSec', 'durationBasis',
    'endType', 'endReason', 'distanceM', 'distanceKind', 'distanceStatus',
    'scoreScreen', 'bestDistanceM', 'scoreReadStatus', 'frames', 'headMisses',
    'headReacquires', 'bodyMisses', 'reversalsBlocked', 'velocityJumps', 'headRechecks',
    'pulseCount', 'measuredPulses', 'overshoot10ms', 'maxGapMs', 'decisionGapP90Ms',
    'pulseAbsErrorP90Ms', 'tailJson', 'headRejectStagesJson',
    'focusBlurs', 'focusGains', 'visibilityHidden', 'tabSwitches',
    'windowSwitches', 'debuggerLost', 'focusEventsJson'
  ];

  function parseDistance(value) {
    if (typeof value !== 'string' || !/^\d+(?:[.,]\d+)?$/.test(value.trim())) return null;
    const distance = Number(value.trim().replace(',', '.'));
    return Number.isFinite(distance) && distance <= Number.MAX_SAFE_INTEGER ? distance : null;
  }

  function stopType(reason) {
    if (reason.startsWith('Game lost keyboard focus')) return 'focus_loss';
    if (reason.startsWith('Head tracking lost')) return 'tracking_failure';
    if (reason.startsWith('Game screen not recognized') || reason.startsWith('Unexpected screen while walking')) {
      return 'scene_failure';
    }
    if (reason.startsWith('Game tab inactive')) return 'tab_inactive';
    if (reason.startsWith('Game tab navigated') || reason.startsWith('Game tab closed')) return 'tab_closed_or_navigated';
    if (reason === 'User stopped') return 'user_stop';
    return 'session_stop';
  }

  const maxRounds = 2000;
  const maxCropBytes = 4 * 1024 * 1024;
  const maxOneCrop = 160 * 1024;
  function createStore(storage) {
    async function put(record) {
      const key = prefix + record.runId;
      let next = { ...record };
      const entries = await storage.get(null);
      const existing = entries[key];
      next.revision = (existing?.revision ?? 0) + 1;
      if (!existing && Object.keys(entries).filter(name => name.startsWith(prefix)).length >= maxRounds) {
        throw new Error('2,000 saved runs reached. Export your CSV and clear archived records first.');
      }
      if (next.evidence) {
        const existingBytes = Object.entries(entries)
          .filter(([name]) => name.startsWith(prefix) && name !== key)
          .reduce((sum, [, item]) => sum + (item?.evidence?.length || 0) * 2, 0);
        if (next.evidence.length * 2 > maxOneCrop ||
            existingBytes + next.evidence.length * 2 > maxCropBytes) {
          delete next.evidence;
          next.scoreScreen = 'omitted_storage_limit';
        }
      }
      await storage.set({ [key]: next });
      return next;
    }

    async function list(activeRunIds) {
      const values = await storage.get(null);
      return Object.entries(values)
        .filter(([key]) => key.startsWith(prefix))
        .map(([, record]) => record.endType === 'in_progress' && !activeRunIds.has(record.runId)
          ? { ...record, endType: 'interrupted' } : record)
        .sort((a, b) => a.startedAt - b.startedAt || a.runId.localeCompare(b.runId));
    }

    async function setDistance(runId, value) {
      const distanceM = parseDistance(value);
      if (distanceM === null) throw new Error('Enter a numeric distance shown on the game screen.');
      const key = prefix + runId;
      const record = (await storage.get(key))[key];
      if (!record || !record.distanceKind) {
        throw new Error('Only a finished round can have a saved distance.');
      }
      await put({ ...record, distanceM, distanceStatus: 'manual_verified' });
    }

    // Only records exactly matching the exported snapshot may be removed.
    // A newly started, resumed or modified round cannot be cleared accidentally.
    async function clearArchived(snapshot, activeRunIds = new Set()) {
      if (!Array.isArray(snapshot) || !snapshot.length || snapshot.length > maxRounds) {
        throw new Error('No confirmed export snapshot available.');
      }
      const keys = [];
      const seen = new Set();
      for (const item of snapshot) {
        if (typeof item?.runId !== 'string' || seen.has(item.runId) ||
            !Number.isFinite(item.startedAt) ||
            !(Number.isFinite(item.endedAt) || (item.endedAt === null &&
              item.endType === 'interrupted')) || item.endType === 'in_progress' ||
            activeRunIds.has(item.runId)) {
          throw new Error('Active or modified records cannot be cleared.');
        }
        seen.add(item.runId);
        const key = prefix + item.runId;
        const record = (await storage.get(key))[key];
        const exactEnd = record?.endType === item.endType ||
          (item.endType === 'interrupted' && record?.endType === 'in_progress' &&
            record?.endedAt == null);
        if (!record || record.startedAt !== item.startedAt ||
            (record.endedAt ?? null) !== item.endedAt || !exactEnd ||
            (record.revision ?? null) !== (item.revision ?? null)) {
          throw new Error('Records changed since export. Download the latest CSV again.');
        }
        keys.push(key);
      }
      await storage.remove(keys);
      return { cleared: keys.length };
    }

    return { put, list, setDistance, clearArchived };
  }

  function withVerifiedDistance(best, record) {
    return record.distanceKind === 'final' &&
      ['manual_verified', 'auto_verified'].includes(record.distanceStatus) &&
      Number.isFinite(record.distanceM) ? Math.max(best ?? 0, record.distanceM) : best;
  }

  function bestDistance(records) {
    return records.reduce(withVerifiedDistance, null);
  }

  function csv(records) {
    let bestDistanceM = null;
    return '\ufeff' + [columns.join(','), ...records.map(record => {
      bestDistanceM = withVerifiedDistance(bestDistanceM, record);
      const elapsed = Number.isFinite(record.startedAt) && Number.isFinite(record.endedAt) &&
        record.endedAt >= record.startedAt
        ? Math.round((record.endedAt - record.startedAt) / 100) / 10 : null;
      const row = { ...record, ...(record.metrics || {}),
        durationSec: elapsed,
        durationBasis: record.endType === 'confirmed_game_over'
          ? 'walking_to_confirmed_over' : 'partial_or_interrupted',
        bestDistanceM,
        tailJson: Array.isArray(record.metrics?.tail) ? JSON.stringify(record.metrics.tail) : '',
        headRejectStagesJson: record.metrics?.headRejectStages
          ? JSON.stringify(record.metrics.headRejectStages) : '',
        focusEventsJson: Array.isArray(record.metrics?.focusEvents)
          ? JSON.stringify(record.metrics.focusEvents) : '' };
      for (const key of ['startedAt', 'endedAt']) {
        if (row[key] != null) row[key] = new Date(row[key]).toISOString();
      }
      return columns.map(key => {
        const value = String(row[key] ?? '');
        return /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
      }).join(',');
    })].join('\r\n') + '\r\n';
  }

  globalThis.__storkAutopilotRunLog = { createStore, csv, stopType, bestDistance };
})();
