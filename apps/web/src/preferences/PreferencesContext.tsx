import { createContext, use, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { CartStorage } from '../cart/cart';
import { loadPreferences, savePreferences, type Preferences } from './preferences';

interface PreferencesContextValue {
  preferences: Preferences;
  update: (change: Partial<Preferences>) => void;
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null);

/** The currency and delivery country the customer chose; kept in the browser between visits. */
export function PreferencesProvider({
  storage,
  children,
}: {
  storage: CartStorage | undefined;
  children: ReactNode;
}) {
  const [preferences, setPreferences] = useState(() => loadPreferences(storage));
  useEffect(() => {
    savePreferences(storage, preferences);
  }, [storage, preferences]);
  const value = useMemo(
    () => ({
      preferences,
      update: (change: Partial<Preferences>) => {
        setPreferences((current) => ({ ...current, ...change }));
      },
    }),
    [preferences],
  );
  return <PreferencesContext value={value}>{children}</PreferencesContext>;
}

export function usePreferences(): PreferencesContextValue {
  const value = use(PreferencesContext);
  if (value === null) throw new Error('usePreferences must be used inside PreferencesProvider.');
  return value;
}
