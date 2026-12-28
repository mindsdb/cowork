import { useEffect, useState } from 'react';

export function useLiveAnnouncement(message: string): string {
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Live regions must mount empty before screen readers can announce a text change.
    setAnnouncement(message);
  }, [message]);
  return announcement;
}
