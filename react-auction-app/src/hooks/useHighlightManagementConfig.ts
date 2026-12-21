import { useCallback, useEffect, useState } from 'react';
import type { Database } from 'firebase/database';
import type { HighlightManagementConfig } from '../types/highlights';
import { HighlightRepository } from '../services/highlights/highlightRepository';
import { realtimeSync } from '../services/realtimeSync';
import { tenantPath } from '../services/tenantPath';

export interface HighlightManagementConfigState {
  /** Null until the first successful snapshot (also null after a failed read). */
  config: HighlightManagementConfig | null;
  /** Set when the subscription is cancelled, e.g. permission denied or network loss. */
  error: Error | null;
  /** Re-subscribes after a failed read. */
  retry: () => void;
}

/** Live tenant HMS config with read-failure state, so admin views can show recovery instead of an endless skeleton. */
export function useHighlightManagementConfigState(db: Database | null = realtimeSync.getDatabase()): HighlightManagementConfigState {
  const [config, setConfig] = useState<HighlightManagementConfig | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!db) return;
    return new HighlightRepository(db, tenantPath('scoring')).subscribeConfig(next => { setError(null); setConfig(next); },
      failure => { console.error('[HighlightManagement]', failure); setError(failure); });
  }, [db, attempt]);
  const retry = useCallback(() => { setError(null); setAttempt(value => value + 1); }, []);
  return { config, error, retry };
}

/** Live tenant HMS config; null until the first RTDB snapshot so watchers never start with stale defaults. */
export function useHighlightManagementConfig(db: Database | null = realtimeSync.getDatabase()): HighlightManagementConfig | null {
  return useHighlightManagementConfigState(db).config;
}
