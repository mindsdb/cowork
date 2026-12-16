// Hand-written types for OAuthFinishPage.jsx, same pattern as CustomMcpFinishPage.d.ts.
// Only the members imported from TypeScript are declared.
import type { JSX } from 'react';

/** The built-in connector sign-in completion page, shown instead of the app. */
export default function OAuthFinishPage(): JSX.Element;

/** For tests: forget this page load's finish. */
export function resetOAuthFinishForTests(): void;
