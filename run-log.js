(() => {
  'use strict';

  const prefix = 'stork-run:';
  const columns = [
    'runId', 'sessionId', 'round', 'extensionVersion', 'controllerVersion', 'mode',
    'startedAt', 'endedAt', 'endType', 'endReason', 'distanceM', 'distanceKind', 'distanceStatus',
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
    if (reason.startsWith('게임이 키보드 포커스를 잃음')) return 'focus_loss';
    if (reason.startsWith('황새 추적 소실')) return 'tracking_failure';
    if (reason.startsWith('게임 화면을 확인하지 못함') || reason.startsWith('주행 중 예상하지 못한 화면 전환')) {
      return 'scene_failure';
    }
    if (reason.startsWith('게임 탭 비활성화')) return 'tab_inactive';
    if (reason.startsWith('게임 탭 이동') || reason.startsWith('게임 탭 닫힘')) return 'tab_closed_or_navigated';
    if (reason === '사용자 정지') return 'user_stop';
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
      if (!existing && Object.keys(entries).filter(name => name.startsWith(prefix)).length >= maxRounds) {
        throw new Error('로컬 판 기록 2000개 한도 · CSV 백업 후 기록 정리가 필요합니다.');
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
      if (distanceM === null) throw new Error('게임 화면에 표시된 거리 숫자를 입력해 주세요.');
      const key = prefix + runId;
      const record = (await storage.get(key))[key];
      if (!record || !record.distanceKind) {
        throw new Error('종료가 확인된 판의 거리를 저장할 수 있습니다.');
      }
      await put({ ...record, distanceM, distanceStatus: 'manual_verified' });
    }

    return { put, list, setDistance };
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
      const row = { ...record, ...(record.metrics || {}), bestDistanceM,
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
