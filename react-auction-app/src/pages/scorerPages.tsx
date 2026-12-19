// ============================================================================
// SCORER PAGE REGISTRY — single source of truth mapping each supported game
// type to its dedicated scorer/admin/overlay pages. Routes and routers must
// look pages up here instead of hardcoding a sport's component.
// ============================================================================

import type { ReactNode } from 'react';
import { ALL_SPORTS, type SportKey } from '../services/tenantService';

import ScoringAdminPage from './ScoringAdminPage';
import ScoreUpdatePage from './ScoreUpdatePage';
import ScoreOBSOverlayPage from './ScoreOBSOverlayPage';
import ScoreCameraPage from './ScoreCameraPage';
import ScoreCameraAdminPage from './ScoreCameraAdminPage';
import ScoreCameraHostPage from './ScoreCameraHostPage';
import ScoreOBSControlDock from './ScoreOBSControlDock';
import ScoreOBSInterruptionPage from './ScoreOBSInterruptionPage';
import LiveQuestionPage from './LiveQuestionPage';
import LiveCommentsPage from './LiveCommentsPage';

import FootballAdminPage from './FootballAdminPage';
import FootballUpdatePage from './FootballUpdatePage';
import FootballOBSOverlayPage from './FootballOBSOverlayPage';
import FootballOBSDockPage from './FootballOBSDockPage';

import KabaddiAdminPage from './KabaddiAdminPage';
import KabaddiUpdatePage from './KabaddiUpdatePage';
import KabaddiOBSOverlayPage from './KabaddiOBSOverlayPage';
import KabaddiOBSDockPage from './KabaddiOBSDockPage';

import CarromAdminPage from './CarromAdminPage';
import CarromUpdatePage from './CarromUpdatePage';
import CarromOBSOverlayPage from './CarromOBSOverlayPage';
import CarromOBSDockPage from './CarromOBSDockPage';

import ScorecardDesignerPage from './ScorecardDesignerPage';
import MobileStudioPage from './MobileStudioPage';

export type ScorerRouteKey =
  | 'admin' | 'update' | 'overlay' | 'obs-dock' | 'obs-interruption'
  | 'camera' | 'camera-admin' | 'camera-host' | 'live-question' | 'live-chat' | 'designer' | 'mobile-app';

/** Sports that currently have an implemented scorer workspace. */
export type SupportedGameType = Extract<SportKey, 'cricket' | 'football' | 'kabaddi' | 'carrom'>;

export const SUPPORTED_GAME_TYPES: SupportedGameType[] = ['cricket', 'football', 'kabaddi', 'carrom'];

export function isSupportedGameType(value: string | null | undefined): value is SupportedGameType {
  return SUPPORTED_GAME_TYPES.includes(value as SupportedGameType);
}

export function gameTypeLabel(gameType: SupportedGameType): string {
  return ALL_SPORTS.find(s => s.key === gameType)?.label ?? gameType;
}

const GAME_TYPE_ICON: Record<SupportedGameType, string> = { cricket: '🏏', football: '⚽', kabaddi: '🤼', carrom: '🎯' };

export function gameTypeIcon(gameType: SupportedGameType): string {
  return GAME_TYPE_ICON[gameType] ?? '🏆';
}

/** Builds a fresh element map on every call — cheap, safe to call per render. */
export function buildScorerPages(): Record<SupportedGameType, Partial<Record<ScorerRouteKey, ReactNode>>> {
  return {
    cricket: {
      admin: <ScoringAdminPage />,
      update: <ScoreUpdatePage />,
      overlay: <ScoreOBSOverlayPage />,
      camera: <ScoreCameraPage />,
      'camera-admin': <ScoreCameraAdminPage />,
      'camera-host': <ScoreCameraHostPage />,
      'obs-dock': <ScoreOBSControlDock />,
      'obs-interruption': <ScoreOBSInterruptionPage />,
      'live-question': <LiveQuestionPage />,
      'live-chat': <LiveCommentsPage />,
      designer: <ScorecardDesignerPage gameType="cricket" />,
      'mobile-app': <MobileStudioPage key="cricket-mobile-app" gameType="cricket" />,
    },
    football: {
      admin: <FootballAdminPage />,
      update: <FootballUpdatePage />,
      overlay: <FootballOBSOverlayPage />,
      camera: <ScoreCameraPage key="football-camera" gameType="football" />,
      'camera-host': <ScoreCameraHostPage key="football-camera-host" gameType="football" />,
      'obs-dock': <FootballOBSDockPage />,
      designer: <ScorecardDesignerPage key="football-designer" gameType="football" />,
      'mobile-app': <MobileStudioPage key="football-mobile-app" gameType="football" />,
    },
    kabaddi: {
      admin: <KabaddiAdminPage />,
      update: <KabaddiUpdatePage />,
      overlay: <KabaddiOBSOverlayPage />,
      camera: <ScoreCameraPage key="kabaddi-camera" gameType="kabaddi" />,
      'camera-host': <ScoreCameraHostPage key="kabaddi-camera-host" gameType="kabaddi" />,
      'obs-dock': <KabaddiOBSDockPage />,
      designer: <ScorecardDesignerPage key="kabaddi-designer" gameType="kabaddi" />,
      'mobile-app': <MobileStudioPage key="kabaddi-mobile-app" gameType="kabaddi" />,
    },
    carrom: {
      admin: <CarromAdminPage />,
      update: <CarromUpdatePage />,
      overlay: <CarromOBSOverlayPage />,
      camera: <ScoreCameraPage key="carrom-camera" gameType="carrom" />,
      'camera-host': <ScoreCameraHostPage key="carrom-camera-host" gameType="carrom" />,
      'obs-dock': <CarromOBSDockPage />,
      designer: <ScorecardDesignerPage key="carrom-designer" gameType="carrom" />,
      'mobile-app': <MobileStudioPage key="carrom-mobile-app" gameType="carrom" />,
    },
  };
}
