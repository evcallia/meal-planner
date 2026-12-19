import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SettingsModal } from '../SettingsModal';
import { DEFAULT_SETTINGS, type Settings } from '../../hooks/useSettings';

vi.mock('../../api/client', () => ({
  getCalendarCacheStatus: vi.fn(() => Promise.resolve({ is_refreshing: false, last_refresh: null })),
  refreshCalendarCache: vi.fn(() => Promise.resolve({ message: 'ok' })),
  getHiddenCalendarEvents: vi.fn(() => Promise.resolve([])),
  unhideCalendarEvent: vi.fn(() => Promise.resolve({ status: 'ok' })),
  sendTestPushNotification: vi.fn(() => Promise.resolve({ sent: 0, results: [] })),
}));
vi.mock('../../hooks/useOnlineStatus', () => ({ useOnlineStatus: vi.fn(() => true) }));
vi.mock('../../db', () => ({
  getLocalHiddenEvents: vi.fn(() => Promise.resolve([])),
  getPendingChanges: vi.fn(() => Promise.resolve([])),
  getCalendarCacheTimestamp: vi.fn(() => Promise.resolve(null)),
}));
vi.mock('../../utils/push', () => ({
  isPushSupported: () => true,
  getPushSubscription: vi.fn(() => Promise.resolve({ endpoint: 'e' })),
  enablePush: vi.fn(),
  disablePush: vi.fn(),
}));

function renderModal(settings: Settings, onUpdate = vi.fn()) {
  render(
    <SettingsModal settings={settings} onUpdate={onUpdate} onClose={vi.fn()} isDark={false} onToggleDarkMode={vi.fn()} />
  );
  screen.getAllByTestId('settings-section-toggle').forEach(btn => fireEvent.click(btn));
  return onUpdate;
}

describe('SettingsModal - Recipe imports notification toggle', () => {
  beforeEach(() => vi.clearAllMocks());

  it('defaults notifyRecipeImport to on', () => {
    expect(DEFAULT_SETTINGS.notifyRecipeImport).toBe(true);
  });

  it('renders on by default and writes notifyRecipeImport when toggled off', async () => {
    const onUpdate = renderModal(DEFAULT_SETTINGS);
    const toggle = await screen.findByRole('switch', { name: /Recipe imports/ });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ notifyRecipeImport: false }));
  });

  it('treats a missing key as on', async () => {
    const { notifyRecipeImport: _omit, ...rest } = DEFAULT_SETTINGS;
    const onUpdate = renderModal(rest as Settings);
    const toggle = await screen.findByRole('switch', { name: /Recipe imports/ });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ notifyRecipeImport: false }));
  });

  it('turns back on from off', async () => {
    const onUpdate = renderModal({ ...DEFAULT_SETTINGS, notifyRecipeImport: false });
    const toggle = await screen.findByRole('switch', { name: /Recipe imports/ });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ notifyRecipeImport: true }));
  });
});
