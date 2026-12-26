import { useEffect, useState } from 'react';

/** Acira is in Light: its appearance, or the OS's when it follows the system (the rule the window draws by). Day and night (DAY-NIGHT.md): a theme's day picture shows in Light. */
export function useLightLook(appearance: string | undefined): boolean {
  const query = '(prefers-color-scheme: dark)', [systemDark, setSystemDark] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches);
  useEffect(() => {
    if (appearance !== 'system' || typeof matchMedia !== 'function') return;
    const m = matchMedia(query), on = () => setSystemDark(m.matches); on(); m.addEventListener('change', on); return () => m.removeEventListener('change', on);
  }, [appearance]);
  return appearance === 'light' || (appearance === 'system' && !systemDark);
}
