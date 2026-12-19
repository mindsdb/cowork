import { useEffect, useState } from 'react';

import { codingApi, type CodingRequestError } from './api';

export function useUnifiedProjectsAvailable(desktopReady: boolean): boolean {
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    if (!desktopReady) return;
    let active = true;
    let delay = 2_000;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const page = await codingApi.projects();
        if (active) setAvailable(page.unified_projects === true);
      } catch (error) {
        const status = (error as CodingRequestError | undefined)?.status;
        // A missing or restricted route is permanent. Throttling and timeouts can recover.
        if (!active || (status && status < 500 && status !== 408 && status !== 429)) return;
        timer = setTimeout(check, delay);
        delay = Math.min(delay * 2, 30_000);
      }
    }
    void check();
    return () => {
      active = false;
      clearTimeout(timer);
      /* A desktop that becomes ready again checks afresh. */
      setAvailable(false);
    };
  }, [desktopReady]);

  return desktopReady && available;
}
