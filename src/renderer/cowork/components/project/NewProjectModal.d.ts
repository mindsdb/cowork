import type { ConnectorConnection } from '../../api';

export default function NewProjectModal(props: {
  open: boolean;
  suspended?: boolean;
  unified?: boolean;
  connections?: ConnectorConnection[];
  onOpenConnectors?: () => void;
  onClose: () => void;
  onCreated?: (project: { id: string; name: string }) => void;
}): JSX.Element;
