import { useEffect, useState } from 'react';
import type { Database } from 'firebase/database';
import type { HighlightManagementConfig } from '../types/highlights';
import { HighlightRepository } from '../services/highlights/highlightRepository';
import { realtimeSync } from '../services/realtimeSync';
import { tenantPath } from '../services/tenantPath';

/** Live tenant HMS config; null until the first RTDB snapshot so watchers never start with stale defaults. */
export function useHighlightManagementConfig(db: Database | null = realtimeSync.getDatabase()): HighlightManagementConfig | null {
  const [config, setConfig] = useState<HighlightManagementConfig | null>(null);
  useEffect(() => {
    if (!db) return;
    return new HighlightRepository(db, tenantPath('scoring')).subscribeConfig(setConfig,
      error => console.error('[HighlightManagement]', error));
  }, [db]);
  return config;
}
