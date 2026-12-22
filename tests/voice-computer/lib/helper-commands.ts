/*
 * The helper's act commands as both helpers decode them (Mac ComputerCore/Command.swift, Windows
 * Cowork.ComputerCore/Command.cs): an E1 case's v1 command must be one of these, or the helper
 * answers bad_command.
 */
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const int = (v: unknown) => Number.isInteger(v);
const str = (v: unknown) => typeof v === 'string';

/** Why a helper act command would be refused, or '' when both helpers take it. */
export function helperCommandProblem(c: Record<string, unknown>): string {
  switch (c.op) {
    case 'move': return num(c.x) && num(c.y) ? '' : 'move needs x, y';
    case 'click': {
      if (!num(c.x) || !num(c.y)) return 'click needs x, y';
      if (c.button !== undefined && !['left', 'right', 'middle'].includes(String(c.button))) return 'button must be left, right or middle';
      if (c.count !== undefined && !(int(c.count) && Number(c.count) >= 1 && Number(c.count) <= 3)) return 'count must be 1 to 3';
      return '';
    }
    case 'drag': return [c.x1, c.y1, c.x2, c.y2].every(num) ? '' : 'drag needs x1, y1, x2, y2';
    case 'scroll': return num(c.x) && num(c.y) && int(c.dx) && int(c.dy) ? '' : 'scroll needs x, y, dx, dy';
    case 'type': return str(c.text) ? '' : 'type needs text';
    case 'press': return Array.isArray(c.keys) && c.keys.length >= 1 && c.keys.length <= 6 && c.keys.every(str) ? '' : 'keys must be 1 to 6 key names';
    case 'wait': return int(c.ms) ? '' : 'wait needs ms';
    case 'open': return str(c.target) && String(c.target).trim() ? '' : 'open needs a target';
    case 'el_press': case 'el_focus': return int(c.n) ? '' : `${String(c.op)} needs n`;
    case 'el_type': return int(c.n) && str(c.text) ? '' : 'el_type needs n and text';
    default: return `unknown op ${String(c.op)}`;
  }
}
