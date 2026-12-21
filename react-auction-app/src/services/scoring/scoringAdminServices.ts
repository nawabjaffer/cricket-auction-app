import type { Database } from 'firebase/database';
import { scoringService } from './ScoringService';
import { obsReplaySourceService } from './obsReplaySourceService';
import { liveCommentService } from '../liveCommentService';
import { cricHeroesMappingService } from '../cricHeroesMappingService';

/**
 * Wires every tenant-scoped service Scoring Admin depends on. The OBS relay is initialised send-only so Highlights
 * library actions (interruption start/stop, cloud retry, retention) can queue commands even when this browser is not
 * connected to OBS; consuming commands remains the job of the OBS connection owner (dock or connected admin bridge).
 */
export function initializeScoringAdminServices(db: Database, scoringBasePath: string): void {
  scoringService.initialize(db, scoringBasePath);
  liveCommentService.initialize(db, scoringBasePath);
  cricHeroesMappingService.initialize(db, scoringBasePath);
  obsReplaySourceService.initialize(db, scoringBasePath);
}
