// Before React loads: a launch that ends an organization switch shows the same
// "Switching to {org}" screen the app showed before the reload, not the generic
// launch screen. lib/orgSwitch.ts writes the record (copy included, since i18n
// isn't loaded yet) and removes this layer once its own screen is up. A
// missing, stale or garbled record shows nothing, and nothing here may throw.
(function () {
  var MAX_AGE_MS = 60000;
  try {
    var r = JSON.parse(sessionStorage.getItem('anton.orgSwitch') || 'null');
    var age = Date.now() - (r && r.startedAt);
    if (!(age >= 0 && age < MAX_AGE_MS) || typeof r.title !== 'string') return;
    var light = document.body.dataset.theme === 'light';
    var ink = light ? '#0E0F10' : '#F2F6FF';
    var muted = light ? '#6B6F73' : '#8A97AE';
    var accent = light ? '#1F9CB0' : 'rgb(34, 211, 238)';
    var track = light ? '#ECECEA' : '#1A2640'; // --surface-3
    // --bg, opaque: the cover that follows hides the field behind its scrim,
    // so the veil does too, and the two frames match.
    var bg = light ? '#FAFAFA' : '#080d18';
    var style = document.createElement('style');
    style.textContent =
      '#org-switch-veil{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:24px;pointer-events:none;background:' + bg + ';font-family:Inter,ui-sans-serif,system-ui,-apple-system,sans-serif}' +
      // Takeover's column: a centred header, then the bar at the full 400 px width.
      '#org-switch-veil>div{display:flex;flex-direction:column;gap:16px;width:100%;max-width:400px;overflow-wrap:anywhere}' +
      '#org-switch-veil .h{display:flex;flex-direction:column;align-items:center;gap:12px;margin-bottom:8px;text-align:center}' +
      '#org-switch-veil .m{display:flex;align-items:center;gap:12px;color:' + muted + '}' +
      '#org-switch-veil .i{width:40px;height:40px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;font-weight:700;font-size:18px;color:' + accent + ';background:color-mix(in srgb,' + accent + ' 18%,' + (light ? '#fff' : '#0E1626') + ')}' +
      '#org-switch-veil .i.f{color:' + muted + ';background:' + track + '}' +
      '#org-switch-veil h1{margin:0;font-size:24px;font-weight:600;line-height:1.25;letter-spacing:-0.01em;color:' + ink + '}' +
      '#org-switch-veil p{margin:0;font-size:13px;line-height:1.6;color:' + muted + '}' +
      '#org-switch-veil .b{height:4px;border-radius:2px;background:' + track + ';overflow:hidden}' +
      '#org-switch-veil .b>span{display:block;width:35%;height:100%;background:' + accent + ';animation:osv 1.4s ease-in-out infinite}' +
      '@keyframes osv{from{transform:translateX(-100%)}to{transform:translateX(300%)}}' +
      '@media (prefers-reduced-motion:reduce){#org-switch-veil .b>span{width:100%;opacity:.5;animation:none}}';
    var el = function (tag, cls, text) {
      var n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text) n.textContent = text;
      return n;
    };
    var initial = function (mark, cls) {
      var name = mark && typeof mark.name === 'string' ? mark.name.trim() : '';
      return el('span', cls, name ? Array.from(name)[0].toLocaleUpperCase() : '?');
    };
    var veil = el('div');
    veil.id = 'org-switch-veil';
    var body = veil.appendChild(el('div'));
    var head = body.appendChild(el('div', 'h'));
    if (r.to) {
      var marks = head.appendChild(el('div', 'm'));
      if (r.from) {
        marks.appendChild(initial(r.from, 'i f'));
        marks.appendChild(el('span', '', '\u2192'));
      }
      marks.appendChild(initial(r.to, 'i'));
    }
    head.appendChild(el('h1', '', r.title));
    if (typeof r.status === 'string' && r.status) head.appendChild(el('p', '', r.status));
    body.appendChild(el('div', 'b')).appendChild(el('span'));
    document.head.appendChild(style);
    document.body.appendChild(veil);
    setTimeout(function () { veil.remove(); }, MAX_AGE_MS - age);
  } catch (e) { /* the generic launch screen follows */ }
})();
