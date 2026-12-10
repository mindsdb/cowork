import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { KEPT_TERMINALS, useKeptTerminal } from './keptTerminals';

function Kept({ name, showing, enabled = true }: { name: string; showing: boolean; enabled?: boolean }) {
  return useKeptTerminal(showing, enabled) ? <div data-testid={name} /> : null;
}

/* One kept Terminal per name; `shown` names the one that shows. */
function terminals(names: string[], shown: string | null, disabled: string[] = []) {
  return <>{names.map(name => <Kept key={name} name={name} showing={name === shown} enabled={!disabled.includes(name)} />)}</>;
}

describe('useKeptTerminal', () => {
  it('mounts a Terminal once it shows, and keeps it after it hides', () => {
    const view = render(terminals(['a'], null));
    expect(view.queryByTestId('a')).toBeNull();
    view.rerender(terminals(['a'], 'a'));
    view.rerender(terminals(['a'], null));
    expect(view.getByTestId('a')).toBeInTheDocument();
  });

  it('lets go of the Terminal that showed longest ago once more than the limit are kept, never the one showing', () => {
    const names = Array.from({ length: KEPT_TERMINALS + 1 }, (_, index) => `t${index}`);
    const view = render(terminals(names, null));
    for (const name of names) view.rerender(terminals(names, name));
    expect(view.queryByTestId('t0')).toBeNull();
    for (const name of names.slice(1)) expect(view.getByTestId(name)).toBeInTheDocument();
    view.rerender(terminals(names, 't0'));
    expect(view.getByTestId('t0')).toBeInTheDocument();
    expect(view.queryByTestId('t1')).toBeNull();
  });

  it('unmounts a kept Terminal when it is no longer enabled', () => {
    const view = render(terminals(['a'], 'a'));
    view.rerender(terminals(['a'], null, ['a']));
    expect(view.queryByTestId('a')).toBeNull();
    view.rerender(terminals(['a'], null));
    expect(view.queryByTestId('a')).toBeNull();
  });
});
