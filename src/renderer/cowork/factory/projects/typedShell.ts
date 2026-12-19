// The type for the plain-JS project label the pane uses. projectLabel.js ships
// no .d.ts, and the factory's files stay in this folder, so the type sits here.
// @ts-expect-error projectLabel.js ships no declaration file.
import { projectLabel as untypedProjectLabel } from '../../lib/projectLabel';
import type { ConnectorConnection } from '../../api';
// @ts-expect-error connectionIdentity.js ships no declaration file.
import { listedConnectionIdentity as listIdentity } from '../../lib/connectionIdentity';

/** The same account label and disambiguation used in Connect Apps and Data. */
export const listedConnectionIdentity = listIdentity as (
  account: ConnectorConnection, accounts: ConnectorConnection[],
) => { title: string; subtitle: string | null };

/** A project's label as every project list shows it: its display name, else its name. */
export const projectLabel = untypedProjectLabel as (
  project: { name?: string | null; display_name?: string | null } | null | undefined,
) => string | null;
