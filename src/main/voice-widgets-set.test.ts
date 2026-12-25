// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { widgetInputLine, widgetInputScript, widgetSetInPage } from './voice-widgets';
import type { WidgetInputRead } from './voice-widgets';

// The widget page's set step (W5, widget_set), run on made-up widget pages. The owner's 11:40 call: "select the
// exponential one" set a <select> by value when its option's value was another word, so it chose nothing and read
// back an empty value ("Function shows , not Exponential.").
afterEach(() => { document.body.innerHTML = ''; });

const page = (html: string) => {
  document.body.innerHTML = html;
  const changes: string[] = [];
  document.body.addEventListener('change', (e) => changes.push((e.target as HTMLElement).id || (e.target as HTMLElement).tagName));
  return changes;
};
// Every element is laid out in these tests (the page's own check skips hidden ones).
const laidOut = () => { for (const e of document.querySelectorAll('*')) (e as HTMLElement).getBoundingClientRect = () => ({ height: 20, width: 100, top: 0, left: 0, bottom: 20, right: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect; };

describe("a widget's control set to an option said", () => {
  it('a <select> whose option values differ from their labels: chosen by label, read back by label', async () => {
    const changes = page('<label for="fn">Function</label><select id="fn"><option value="sq">Square</option><option value="exp">Exponential</option></select>');
    laidOut();
    const read = await widgetSetInPage(document, { label: 'Function', value: 'Exponential' });
    expect(read).toEqual({ found: true, control: 'Function', value: 'Exponential' });
    expect((document.getElementById('fn') as HTMLSelectElement).value).toBe('exp');
    expect(changes).toEqual(['fn']);
    expect(widgetInputLine({ op: 'set', label: 'Function', value: 'Exponential' }, [read])).toEqual({ ok: true, line: 'Function is at Exponential now.' });
  });

  it('matches by value too, by the words of a label ("exponential" for "Exponential (y = eˣ)"), and folds case and accents', async () => {
    page('<label for="fn">Función</label><select id="fn"><option value="square">Square (y = x²)</option><option value="exp">Exponential (y = eˣ)</option></select>');
    laidOut();
    expect(await widgetSetInPage(document, { label: 'funcion', value: 'exp' })).toMatchObject({ value: 'Exponential (y = eˣ)' });
    expect(await widgetSetInPage(document, { label: 'Function selector', value: 'square' })).toMatchObject({ value: 'Square (y = x²)' });
    expect(await widgetSetInPage(document, { label: 'function', value: 'EXPONENTIAL' })).toMatchObject({ value: 'Exponential (y = eˣ)' });
  });

  it('an option it does not have: nothing changes, and the line says the options there are', async () => {
    const changes = page('<label for="fn">Function</label><select id="fn"><option value="sq">Square</option><option value="exp">Exponential</option></select>');
    laidOut();
    const read = await widgetSetInPage(document, { label: 'Function', value: 'Logarithm' });
    expect(read).toEqual({ found: true, control: 'Function', value: 'Square', options: ['Square', 'Exponential'] });
    expect(changes).toEqual([]);
    expect(widgetInputLine({ op: 'set', label: 'Function', value: 'Logarithm' }, [read])).toEqual({ ok: false, line: 'Function has no Logarithm option; it has Square, Exponential, and shows Square.' });
  });

  it('a custom listbox (role combobox): opened, its option pressed, read back from the option selected', async () => {
    page(`<span id="lbl">Function</span>
      <div id="box" role="combobox" aria-labelledby="lbl" aria-expanded="false" aria-controls="opts">Square</div>
      <ul id="opts" role="listbox" hidden><li role="option" data-value="sq" aria-selected="true">Square</li><li role="option" data-value="exp" aria-selected="false">Exponential</li></ul>`);
    laidOut();
    const box = document.getElementById('box')!;
    const opts = document.getElementById('opts')!;
    box.addEventListener('click', () => { opts.hidden = false; box.setAttribute('aria-expanded', 'true'); });
    for (const o of opts.querySelectorAll('[role=option]')) {
      o.addEventListener('click', () => {
        for (const x of opts.querySelectorAll('[role=option]')) x.setAttribute('aria-selected', String(x === o));
        box.textContent = o.textContent;
        opts.hidden = true;
      });
    }
    const read = await widgetSetInPage(document, { label: 'Function', value: 'Exponential' });
    expect(read).toEqual({ found: true, control: 'Function', value: 'Exponential' });
    expect(box.textContent).toBe('Exponential');
  });

  it("the page script carries it: it runs in the page with nothing from outside", async () => {
    page('<label for="fn">Function</label><select id="fn"><option value="sq">Square</option><option value="exp">Exponential</option></select>');
    laidOut();
    const script = widgetInputScript({ op: 'set', label: 'Function', value: 'Exponential' });
    const read = await (new Function(`return ${script};`)() as Promise<WidgetInputRead>);
    expect(read).toMatchObject({ found: true, value: 'Exponential' });
  });

  it('a range still says its bounds, and a field still takes text', async () => {
    page('<label for="pt">Point</label><input id="pt" type="range" min="0" max="10"><label for="nm">Name</label><input id="nm" type="text">');
    laidOut();
    expect(await widgetSetInPage(document, { label: 'point', value: '3' })).toMatchObject({ control: 'Point', value: '3', min: '0', max: '10' });
    expect(await widgetSetInPage(document, { label: 'name', value: 'Northwind' })).toMatchObject({ control: 'Name', value: 'Northwind' });
    expect(widgetInputLine({ op: 'set', label: 'Function', value: 'Exponential' }, [{ found: true, control: 'Function', value: '' }]).line).toBe("Function didn't take Exponential; it shows nothing.");
  });
});
