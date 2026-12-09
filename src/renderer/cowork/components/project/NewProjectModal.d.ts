import type { ConnectorConnection } from '../../api';

export default function NewProjectModal(props: {
  open: boolean;
  suspended?: boolean;
  unified?: boolean;
  connections?: ConnectorConnection[];
  onOpenConnectors?: () => void;
  onClose: () => void;
  onCreated?: (project: { id: string; name: string }) => void;
  /** Clone a repository added by URL into a folder the user picks, and require a base branch on every repository row. */
  cloneRepositories?: boolean;
}): JSX.Element;
