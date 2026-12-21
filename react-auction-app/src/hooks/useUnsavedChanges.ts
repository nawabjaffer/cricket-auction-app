import { useEffect } from 'react';
import { unsavedChanges } from '../services/unsavedChanges';

/** While `dirty`, registers the editor for in-app navigation guards and asks the browser to confirm closing or reloading. */
export function useUnsavedChanges(key: string, dirty: boolean, label: string): void {
  useEffect(() => {
    if (!dirty) return;
    unsavedChanges.set(key, label);
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => {
      unsavedChanges.set(key, false);
      window.removeEventListener('beforeunload', warn);
    };
  }, [key, dirty, label]);
}
