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

function renderModal(settings: Settings, onUpdate = vi.fn(), recipeImportAvailable = true) {
  render(
    <SettingsModal settings={settings} onUpdate={onUpdate} onClose={vi.fn()} isDark={false} onToggleDarkMode={vi.fn()} recipeImportAvailable={recipeImportAvailable} />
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

describe('SettingsModal - Import feature toggle', () => {
  beforeEach(() => vi.clearAllMocks());

  it('defaults featureImport to off', () => {
    expect(DEFAULT_SETTINGS.featureImport).toBe(false);
  });

  it('offers an Import toggle that writes featureImport', async () => {
    const onUpdate = renderModal(DEFAULT_SETTINGS);
    const toggle = screen.getByRole('switch', { name: /^Import/ });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith({ featureImport: true }));
  });

  it('shows Import off for the default settings', () => {
    renderModal(DEFAULT_SETTINGS);
    expect(screen.getByRole('switch', { name: /^Import/ })).toHaveAttribute('aria-checked', 'false');
  });

  it('counts Import toward the at-least-one-tab rule', () => {
    renderModal({
      ...DEFAULT_SETTINGS,
      featureImport: true,
      featureMeals: false, featurePantry: false, featureGrocery: false, featureTravel: false, featureLists: false,
    });
    expect(screen.getByRole('switch', { name: /^Import/ })).toBeDisabled();
  });

  it('ignores a stale Import setting when the server has no import', () => {
    renderModal({
      ...DEFAULT_SETTINGS,
      featureMeals: true, featurePantry: false, featureGrocery: false, featureTravel: false, featureLists: false,
    }, vi.fn(), false);
    expect(screen.getByRole('switch', { name: /^Meals/ })).toBeDisabled();
  });

  it('hides the Import and Recipe imports toggles when the server has no import', () => {
    renderModal(DEFAULT_SETTINGS, vi.fn(), false);
    expect(screen.queryByRole('switch', { name: /^Import/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: /Recipe imports/ })).not.toBeInTheDocument();
  });
});

describe('SettingsModal - Mealie recipes toggle', () => {
  beforeEach(() => vi.clearAllMocks());

  function renderMealie(mealieAvailable: boolean, onSyncMealie = vi.fn(() => Promise.resolve(true)), mealieRecipes = true) {
    const onUpdate = vi.fn();
    render(
      <SettingsModal settings={{ ...DEFAULT_SETTINGS, mealieRecipes }} onUpdate={onUpdate} onClose={vi.fn()} isDark={false} onToggleDarkMode={vi.fn()} mealieAvailable={mealieAvailable} onSyncMealie={onSyncMealie} />
    );
    screen.getAllByTestId('settings-section-toggle').forEach(btn => fireEvent.click(btn));
    return { onUpdate, onSyncMealie };
  }

  it('saves the recipe app name and link on blur', () => {
    const { onUpdate } = renderMealie(true);
    const name = screen.getByRole('textbox', { name: 'Recipe app name' });
    fireEvent.change(name, { target: { value: ' Meshi ' } });
    expect(onUpdate).not.toHaveBeenCalled();
    fireEvent.blur(name);
    expect(onUpdate).toHaveBeenCalledWith({ recipeAppName: 'Meshi' });
    const link = screen.getByRole('textbox', { name: 'Recipe app link' });
    fireEvent.change(link, { target: { value: 'meshi://recipe/{slug}' } });
    fireEvent.blur(link);
    expect(onUpdate).toHaveBeenCalledWith({ recipeAppLink: 'meshi://recipe/{slug}' });
  });

  it('hides the recipe app fields when Mealie recipes are off', () => {
    renderMealie(true, undefined, false);
    expect(screen.queryByRole('textbox', { name: 'Recipe app name' })).toBeNull();
  });

  it('defaults mealieRecipes to on', () => {
    expect(DEFAULT_SETTINGS.mealieRecipes).toBe(true);
  });

  it('is hidden when Mealie is unavailable', () => {
    renderMealie(false);
    expect(screen.queryByText('Mealie recipes')).toBeNull();
    expect(screen.queryByText('Sync recipes now')).toBeNull();
  });

  it('toggles the setting and syncs on demand', async () => {
    const off = renderMealie(true, vi.fn(() => Promise.resolve(true)), false);
    fireEvent.click(screen.getByRole('switch', { name: /Mealie recipes/ }));
    await waitFor(() => expect(off.onUpdate).toHaveBeenCalledWith({ mealieRecipes: true }));
  });

  it('syncs on demand when the setting is on', async () => {
    const { onSyncMealie } = renderMealie(true);
    fireEvent.click(screen.getByText('Sync recipes now'));
    await waitFor(() => expect(onSyncMealie).toHaveBeenCalled());
  });

  it('hides the sync button when the setting is off', () => {
    renderMealie(true, vi.fn(() => Promise.resolve(true)), false);
    expect(screen.queryByText('Sync recipes now')).toBeNull();
  });

  it('shows an error when the sync fails', async () => {
    renderMealie(true, vi.fn(() => Promise.resolve(false)));
    fireEvent.click(screen.getByText('Sync recipes now'));
    expect(await screen.findByText('Could not sync recipes')).toBeInTheDocument();
  });

  it('drops the sync error when the setting is turned off', async () => {
    const onSyncMealie = vi.fn(() => Promise.resolve(false));
    const props = { onUpdate: vi.fn(), onClose: vi.fn(), isDark: false, onToggleDarkMode: vi.fn(), mealieAvailable: true, onSyncMealie };
    const { rerender } = render(<SettingsModal settings={{ ...DEFAULT_SETTINGS, mealieRecipes: true }} {...props} />);
    screen.getAllByTestId('settings-section-toggle').forEach(btn => fireEvent.click(btn));
    fireEvent.click(screen.getByText('Sync recipes now'));
    expect(await screen.findByText('Could not sync recipes')).toBeInTheDocument();
    rerender(<SettingsModal settings={{ ...DEFAULT_SETTINGS, mealieRecipes: false }} {...props} />);
    expect(screen.queryByText('Could not sync recipes')).toBeNull();
    rerender(<SettingsModal settings={{ ...DEFAULT_SETTINGS, mealieRecipes: true }} {...props} />);
    expect(screen.queryByText('Could not sync recipes')).toBeNull();
  });
});
