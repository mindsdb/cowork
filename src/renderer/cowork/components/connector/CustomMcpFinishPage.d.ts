// Hand-written types for CustomMcpFinishPage.jsx, same pattern as ConfirmModal.d.ts.
// Only the members imported from TypeScript are declared.
import type { JSX } from 'react';

/** The custom MCP sign-in completion page, shown instead of the app. */
export default function CustomMcpFinishPage(): JSX.Element;

/** For tests: forget this page load's finish. */
export function resetCustomMcpFinishForTests(): void;
