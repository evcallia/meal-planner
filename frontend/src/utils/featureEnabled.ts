import type { Settings } from '../hooks/useSettings';

// Import is opt-in; the other features are on unless saved as false.
export function featureEnabled(settings: Settings, key: keyof Settings): boolean {
  return key === 'featureImport' ? settings.featureImport === true : settings[key] !== false;
}
