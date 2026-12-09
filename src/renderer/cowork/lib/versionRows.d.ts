// Hand-written types for versionRows.js. Only the members imported from
// TypeScript are declared.
import type { FactoryVersionResult } from '../factory/factoryVersion';

export const BUILD_KIND_LABELS: Record<'dev' | 'preview' | 'stable' | 'prod', string>;

export interface VersionRowsArgs {
  versionInfo: { app?: string; ui?: string | null; source?: string; buildKind?: string | null } | null;
  bakedVersion: string;
  serverVersion: string;
  antonVersion: string;
  factoryVersion?: FactoryVersionResult | null;
  shellTooOld?: boolean;
  osCappedMacosMajor?: number | null;
  backendPlaceholder?: string;
  factoryPlaceholder?: string;
  factoryPendingPlaceholder?: string;
}

/** The version table as ordered [label, value] pairs. */
export function versionRows(args: VersionRowsArgs): [string, string][];
