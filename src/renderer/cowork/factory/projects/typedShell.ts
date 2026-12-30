// Types for the helpers the pane uses, narrowed to what the pane passes.
import { projectLabel as untypedProjectLabel } from '../../lib/projectLabel';
import type { ConnectorConnection } from '../../api';
import { listedConnectionIdentity as listIdentity } from '../../lib/connectionIdentity';

/** The same account label and disambiguation used in Connect Apps and Data. */
export const listedConnectionIdentity = listIdentity as (
  account: ConnectorConnection, accounts: ConnectorConnection[],
) => { title: string; subtitle: string | null };

/** A project's label as every project list shows it: its display name, else its name. */
export const projectLabel = untypedProjectLabel as (
  project: { name?: string | null; display_name?: string | null } | null | undefined,
) => string | null;
