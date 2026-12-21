import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HighlightManagementConfig } from '../types/highlights';
import type { MatchSetup } from '../types/scoring';
import { DEFAULT_HIGHLIGHT_MANAGEMENT_CONFIG } from '../services/highlights/highlightConfig';
import { unsavedChanges } from '../services/unsavedChanges';

const mocks = vi.hoisted(() => ({
  config: null as HighlightManagementConfig | null,
  error: null as Error | null,
  retry: vi.fn(),
  saveConfig: vi.fn(),
  executeRelayCommand: vi.fn(),
}));

vi.mock('../hooks/useHighlightManagementConfig', () => ({
  useHighlightManagementConfig: () => mocks.config,
  useHighlightManagementConfigState: () => ({ config: mocks.config, error: mocks.error, retry: mocks.retry }),
}));
vi.mock('../services/realtimeSync', () => ({ realtimeSync: { getDatabase: () => ({}) } }));
vi.mock('../services/highlights/highlightRepository', () => ({
  HighlightRepository: class {
    saveConfig = mocks.saveConfig;
    subscribeCaptures(_matchId: string, callback: (captures: unknown[]) => void) { callback([]); return () => undefined; }
  },
}));
vi.mock('../services/scoring/obsReplaySourceService', () => ({ obsReplaySourceService: { executeRelayCommand: mocks.executeRelayCommand } }));
vi.mock('../services/obsService', () => ({ obsService: { isConnected: () => false, onConnectionChange: () => () => undefined } }));

import { HighlightIntegrationSettings, HighlightManagementPanel } from '../components/HighlightManagementPanel';

const config = (change: (c: HighlightManagementConfig) => void = () => undefined) => {
  const next = structuredClone(DEFAULT_HIGHLIGHT_MANAGEMENT_CONFIG);
  next.storage.cloud.enabled = true;
  next.storage.cloud.bucket = 'clips';
  next.storage.cloud.retentionDays = 30;
  change(next);
  return next;
};
const settings = () => <HighlightIntegrationSettings teams={[]} baseUrl="https://app" onFeedback={vi.fn()} />;

describe('HighlightManagementPanel UX', () => {
  beforeEach(() => {
    mocks.config = null;
    mocks.error = null;
    mocks.retry.mockReset();
    mocks.saveConfig.mockReset().mockResolvedValue(undefined);
    mocks.executeRelayCommand.mockReset();
  });
  afterEach(cleanup);

  it('shows a loading skeleton instead of default values until settings load', () => {
    const { rerender } = render(settings());
    expect(screen.getByRole('status', { name: 'Loading highlight settings' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save highlight settings' })).not.toBeInTheDocument();
    mocks.config = config();
    rerender(settings());
    expect(screen.getByRole('button', { name: 'Save highlight settings' })).toBeDisabled();
    expect(screen.getByText('All changes saved.')).toBeInTheDocument();
  });

  it('lets a number field be cleared without saving 0', async () => {
    mocks.config = config();
    render(settings());
    const retention = screen.getByLabelText(/Cloud retention/);
    fireEvent.change(retention, { target: { value: '' } });
    expect(retention).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Save highlight settings' })).toBeDisabled();
    fireEvent.change(retention, { target: { value: '45' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save highlight settings' })); });
    expect(mocks.saveConfig).toHaveBeenCalledTimes(1);
    expect(mocks.saveConfig.mock.calls[0][0].storage.cloud.retentionDays).toBe(45);
  });

  it('requires confirmation before applying cloud retention; Escape cancels', async () => {
    mocks.config = config();
    const match = { id: 'm1', status: 'live', teamA: { name: 'A' }, teamB: { name: 'B' } } as unknown as MatchSetup;
    render(<HighlightManagementPanel matches={[match]} onFeedback={vi.fn()} onOpenSettings={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Match'), { target: { value: 'm1' } });
    expect(screen.getByText('No captured highlights for this match yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Apply cloud retention' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete expired cloud clips?' });
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(mocks.executeRelayCommand).not.toHaveBeenCalled();

    mocks.executeRelayCommand.mockResolvedValue({ success: true });
    fireEvent.click(screen.getByRole('button', { name: 'Apply cloud retention' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete expired clips' })); });
    expect(mocks.executeRelayCommand).toHaveBeenCalledWith('m1', '__highlight_retention__');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('shows a recoverable error instead of an endless skeleton when settings cannot be read', () => {
    mocks.error = new Error('permission_denied');
    render(settings());
    expect(screen.queryByRole('status', { name: 'Loading highlight settings' })).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load highlight settings.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(mocks.retry).toHaveBeenCalledTimes(1);
  });

  it('blocks saving out-of-range numbers and marks invalid text fields', () => {
    mocks.config = config();
    render(settings());
    const retention = screen.getByLabelText(/Cloud retention/);
    fireEvent.change(retention, { target: { value: '-1' } });
    expect(retention).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Cloud retention (days) must be a number from 0 to 3650.');
    const save = screen.getByRole('button', { name: 'Save highlight settings' });
    expect(save).toBeDisabled();
    fireEvent.submit(save.closest('form')!);
    expect(mocks.saveConfig).not.toHaveBeenCalled();

    fireEvent.change(retention, { target: { value: '30' } });
    const bucket = screen.getByRole('textbox', { name: 'Bucket' });
    fireEvent.change(bucket, { target: { value: 'Bad Bucket!' } });
    expect(bucket).toHaveAttribute('aria-invalid', 'true');
    expect(bucket).toHaveAccessibleDescription(expect.stringContaining('Enter a valid bucket name.'));
  });

  it('saves on Enter through the settings form', async () => {
    mocks.config = config();
    render(settings());
    fireEvent.change(screen.getByLabelText(/Cloud retention/), { target: { value: '60' } });
    await act(async () => { fireEvent.submit(screen.getByRole('button', { name: 'Save highlight settings' }).closest('form')!); });
    expect(mocks.saveConfig).toHaveBeenCalledTimes(1);
    expect(mocks.saveConfig.mock.calls[0][0].storage.cloud.retentionDays).toBe(60);
  });

  it('registers unsaved edits for navigation guards until they are discarded', () => {
    mocks.config = config();
    render(settings());
    expect(unsavedChanges.labels()).toEqual([]);
    fireEvent.change(screen.getByLabelText(/Cloud retention/), { target: { value: '90' } });
    expect(unsavedChanges.labels()).toEqual(['Highlight settings']);
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(unsavedChanges.labels()).toEqual([]);
    expect(screen.getByLabelText(/Cloud retention/)).toHaveValue(30);
  });

  it('shows interruption playlists in saved play order and saves reordering', async () => {
    mocks.config = config(c => { c.interruption.playlists = ['best_catches', 'match']; });
    render(settings());
    const order = screen.getByRole('list', { name: 'Play order' });
    expect([...order.querySelectorAll('li')].map(item => item.textContent)).toEqual([
      expect.stringMatching(/^Best catches/), expect.stringMatching(/^Match highlights/),
    ]);
    const down = screen.getByRole('button', { name: /^Move Best catches down/ });
    expect(screen.getByRole('button', { name: /^Move Best catches up/ })).toBeDisabled();
    fireEvent.click(down);
    expect(screen.getByRole('button', { name: /^Move Best catches up \(plays 2nd\)/ })).toHaveFocus();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save highlight settings' })); });
    expect(mocks.saveConfig.mock.calls[0][0].interruption.playlists).toEqual(['match', 'best_catches']);
  });

  it('warns when another session replaces unsaved edits', () => {
    mocks.config = config();
    const { rerender } = render(settings());
    fireEvent.change(screen.getByLabelText(/Cloud retention/), { target: { value: '90' } });
    mocks.config = config(c => { c.storage.cloud.bucket = 'other-bucket'; });
    rerender(settings());
    expect(screen.getByText('Settings were updated from another session.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Bucket' })).toHaveValue('other-bucket');
  });

  it('keeps unsaved edits when a reconnect re-delivers the same settings', () => {
    mocks.config = config();
    const { rerender } = render(settings());
    fireEvent.change(screen.getByLabelText(/Cloud retention/), { target: { value: '90' } });
    mocks.config = config();
    rerender(settings());
    expect(screen.getByLabelText(/Cloud retention/)).toHaveValue(90);
    expect(screen.queryByText('Settings were updated from another session.')).not.toBeInTheDocument();
  });

  it('keeps focus inside the confirmation dialog while its action is pending', async () => {
    mocks.config = config();
    const match = { id: 'm1', status: 'live', teamA: { name: 'A' }, teamB: { name: 'B' } } as unknown as MatchSetup;
    let finish: (value: { success: boolean }) => void = () => undefined;
    mocks.executeRelayCommand.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    render(<HighlightManagementPanel matches={[match]} onFeedback={vi.fn()} onOpenSettings={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Match'), { target: { value: 'm1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply cloud retention' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete expired clips' })); });
    const dialog = screen.getByRole('alertdialog', { name: 'Delete expired cloud clips?' });
    expect(dialog).toHaveFocus();
    expect(dialog).toHaveAttribute('aria-busy', 'true');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    await act(async () => { finish({ success: true }); });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
