import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Switch } from '../../components/ui/Switch';
import { ToggleGroup } from '../../components/ui/ToggleGroup';
import { Section } from './settingsLayout';

it('only uses the inline layout for a single switch or toggle group', () => {
  const control = <Switch checked={false} onCheckedChange={vi.fn()} />;
  const { container, rerender } = render(<Section>{control}</Section>);
  const inline = () => container.querySelector('.settings-section--inline');
  expect(inline()).toBeTruthy();

  rerender(
    <Section>
      <ToggleGroup value="a" onValueChange={vi.fn()} options={[{ value: 'a', label: 'A' }]} />
    </Section>,
  );
  expect(inline()).toBeTruthy();

  rerender(<Section>Plain text</Section>);
  expect(inline()).toBeNull();

  rerender(<Section>{control}<input /></Section>);
  expect(inline()).toBeNull();
});
