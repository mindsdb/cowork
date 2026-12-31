type TimeRange = { start: number; end?: number };
type TimeAnchor = TimeRange & { kind: 'time'; variant?: string; track?: 'music' | 'voice' | 'sfx' };
type Scene = { start: number; end: number; label?: string };

export function formatVideoTime(seconds: number): string;
export function formatTimeRange(anchor: TimeRange | null): string;
export function spokenTimeRange(anchor: TimeRange | null): string;
export function makeTimeAnchor(start: number, end?: number | null, variant?: string | null): TimeAnchor | null;
export function parseTimeAnchor(selector: unknown): TimeAnchor | null;
export function timeAnchorSelector(anchor: TimeAnchor): string;
export function anchorForRequest(anchor: TimeAnchor | null): TimeAnchor | null;
export function scenesForAnchor(anchor: TimeRange | null, scenes: Scene[]): Scene[];
export function sceneAt(seconds: number, scenes: Scene[]): Scene | null;
export function timeScopeLine(anchor: TimeRange | null, scenes?: Scene[]): string;
export function leadingTimeAnchor(request: string): TimeAnchor | null;
