import { expect, it } from 'vitest';
import { formatExactDuration } from './duration';

it('never rounds a duration up to 60 seconds', () => {
  expect([740, 12_345, 59_990, 119_600, 3_900_000].map(formatExactDuration))
    .toEqual(['740ms', '12.3s', '59.9s', '1m 59s', '1h 5m']);
});
