import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Button from './Button';

describe('Button', () => {
  it('renders a type="button" by default (never submits a form by accident)', () => {
    render(<Button>Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'button');
  });

  it('composes classes from variant/size/flags; md adds no size token, default variant is explicit', () => {
    render(<Button>Plain</Button>);
    expect(screen.getByRole('button', { name: 'Plain' })).toHaveClass('btn', 'default', { exact: true });

    render(
      <Button variant="danger" size="sm" icon block className="extra" aria-label="Del">
        x
      </Button>,
    );
    const btn = screen.getByRole('button', { name: 'Del' });
    for (const cls of ['btn', 'danger', 'sm', 'icon', 'block', 'extra']) {
      expect(btn).toHaveClass(cls);
    }
  });

  it('emits the dense xxs size token', () => {
    render(<Button size="xxs" icon aria-label="Pin">x</Button>);
    expect(screen.getByRole('button', { name: 'Pin' })).toHaveClass('btn', 'default', 'xxs', 'icon', { exact: true });
  });

  it('falls back to default variant/size on unknown values instead of leaking junk classes', () => {
    render(<Button variant="sparkly" size="xxl">Odd</Button>);
    expect(screen.getByRole('button', { name: 'Odd' })).toHaveClass('btn', 'default', { exact: true });
  });

  it('renders danger-solid (escalated destructive) as one variant class, not a compound', () => {
    render(<Button variant="danger-solid">Delete permanently</Button>);
    expect(screen.getByRole('button', { name: 'Delete permanently' })).toHaveClass('btn', 'danger-solid', { exact: true });
  });

  it('draws a link apart from .btn, with only its caller\'s class', () => {
    render(<Button variant="link" className="ml-auto">Retry</Button>);
    const link = screen.getByRole('button', { name: 'Retry' });
    expect(link).toHaveClass('btn-link', 'ml-auto', { exact: true });
    expect(link).toHaveAttribute('type', 'button');
  });

  it('a link gives no size or box class, even to a caller TypeScript does not check', () => {
    render(<Button variant="link" size="sm" icon block toggle>Retry</Button>);
    expect(screen.getByRole('button', { name: 'Retry' })).toHaveClass('btn-link', { exact: true });
  });

  it('a link keeps its ref, submit type, aria props, disabled state and render', async () => {
    const user = userEvent.setup();
    const ref = { current: null };
    const onClick = vi.fn();
    render(
      <>
        <Button variant="link" ref={ref} type="submit" aria-expanded="false" onClick={onClick}>Show</Button>
        <Button variant="link" disabled onClick={onClick}>Undo</Button>
        <Button variant="link" nativeButton={false} render={<a href="/docs" />}>Docs</Button>
      </>,
    );
    const show = screen.getByRole('button', { name: 'Show' });
    expect(ref.current).toBe(show);
    expect(show).toHaveAttribute('type', 'submit');
    expect(show).toHaveAttribute('aria-expanded', 'false');
    await user.click(show);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Docs')).toHaveAttribute('href', '/docs');
    expect(screen.getByText('Docs')).toHaveClass('btn-link', { exact: true });
  });

  it('marks a button that stays filled while it is on', () => {
    render(<Button icon variant="subtle" size="sm" toggle aria-pressed="true" aria-label="Details">x</Button>);
    expect(screen.getByRole('button', { name: 'Details' })).toHaveClass('btn', 'subtle', 'sm', 'icon', 'btn-toggle', { exact: true });
  });

  it('forwards rest props: click handlers fire, disabled blocks them', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <>
        <Button onClick={onClick}>Go</Button>
        <Button onClick={onClick} disabled>
          Frozen
        </Button>
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Go' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Frozen' }));
    expect(onClick).toHaveBeenCalledTimes(1); // unchanged
    expect(screen.getByRole('button', { name: 'Frozen' })).toBeDisabled();
  });

  it('forwards its ref to the underlying <button> (so it can back a Base UI Menu trigger)', () => {
    const ref = { current: null };
    render(<Button ref={ref}>Trigger</Button>);
    const btn = screen.getByRole('button', { name: 'Trigger' });
    expect(ref.current).toBe(btn);
    expect(ref.current).toBeInstanceOf(HTMLButtonElement);
  });
});

describe('the link and toggle rules in globals.css', () => {
  const rules = new Map();
  postcss.parse(readFileSync(resolve(process.cwd(), 'src/renderer/cowork/styles/globals.css'), 'utf8')).walkRules((rule) => {
    if (!/\.btn-(link|toggle)\b/.test(rule.selector)) return;
    rules.set(rule.selector, Object.fromEntries(rule.nodes.filter((node) => node.type === 'decl').map(({ prop, value }) => [prop, value])));
  });

  it('a link is accent text at 12.5px with no underline and no box', () => {
    expect(rules.get('.btn-link')).toMatchObject({
      color: 'var(--link-ink)', font: 'inherit', 'font-size': '12.5px', 'font-weight': '400',
      'text-decoration': 'none', padding: '0', border: '0', background: 'none',
    });
  });

  it('a link leaves its layout to the caller', () => {
    for (const prop of ['display', 'margin', 'width', 'text-align']) expect(rules.get('.btn-link')).not.toHaveProperty(prop);
  });

  it('no theme or skin draws a link its own way', () => {
    expect([...rules.keys()].filter((selector) => /btn-link/.test(selector) && /data-(theme|skin)/.test(selector))).toEqual([]);
  });

  it('only a toggle button is filled while it is on', () => {
    const on = [...rules].filter(([selector]) => /aria-pressed/.test(selector));
    expect(on).toEqual([[expect.stringMatching(/^\.btn\.subtle\.btn-toggle:is\(/), { background: 'var(--surface-3)', color: 'var(--ink)' }]]);
  });
});

describe('the focus ring in globals.css', () => {
  /* Each selector on its own with its box-shadow, in the file's order. */
  const shadows = [];
  postcss.parse(readFileSync(resolve(process.cwd(), 'src/renderer/cowork/styles/globals.css'), 'utf8')).walkRules((rule) => {
    rule.walkDecls('box-shadow', ({ value }) => shadows.push(...rule.selectors.map((selector) => ({ selector, value }))));
  });
  const last = (test) => shadows.filter(({ selector }) => test.test(selector)).at(-1);

  it('shows on a default button in dark, over the flat look of its other states', () => {
    /* These selectors weigh the same with one state each, so the last one wins. */
    expect(last(/^body\[data-theme="dark"\] \.btn\.default(:|$)/)).toEqual({
      selector: 'body[data-theme="dark"] .btn.default:focus-visible', value: last(/^\.btn:focus-visible$/).value,
    });
  });

  it('stays the tip\'s own on a button in the first-artifact tip, in both themes', () => {
    expect(last(/\.btn\.default:focus-visible$/)).toEqual({
      selector: 'body .first-artifact-tip .btn.default:focus-visible', value: last(/^body \.first-artifact-tip \.btn:focus-visible$/).value,
    });
  });
});
