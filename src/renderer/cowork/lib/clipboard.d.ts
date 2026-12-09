export function copyText(value: unknown): Promise<boolean>;
export function copyRich(content: { text: string; html?: string }): Promise<boolean>;
export function trimCopiedSelection(event: { preventDefault(): void; clipboardData: DataTransfer | null; currentTarget: EventTarget | null }): void;
