export function subscribeOrganizationChanges(listener: (subject: unknown) => void): () => void;
export function notifyOrganizationChanged(subject: unknown): void;
