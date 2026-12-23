/*
 * Factory's signed-out lines and their Sign in, which runs Cowork's own
 * sign-in (useSso's handleSsoSignIn). App hands that flow down through
 * FactorySignInProvider. A surface draws these only while
 * useFactorySignedOut says so: main says `signed_out` and Cowork's service
 * answers. A signed-in or not-yet-known window, or one whose service doesn't
 * answer, never offers Sign in, whatever a request answered.
 */
import { createContext, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import './sign-in.css';

/* Starts Cowork's sign-in, or null where the window can't sign in, as on the web. */
const FactorySignInContext = createContext<(() => Promise<void>) | null>(null);

export function useFactorySignIn(): (() => Promise<void>) | null {
  return useContext(FactorySignInContext);
}

/* App's sign-in is a new function on every render. The click calls the
   newest one through a ref, so the context's value changes only when the
   sign-in comes or goes, and the lines below don't draw again with App. */
export function FactorySignInProvider({ signIn, children }: { signIn?: () => Promise<void> | void; children: ReactNode }) {
  const latest = useRef(signIn);
  useLayoutEffect(() => { latest.current = signIn; }, [signIn]);
  const offered = signIn !== undefined;
  /* The sign-in shows its own failure on Settings' account card (useSso). */
  const value = useMemo(() => (offered ? async () => { await latest.current?.(); } : null), [offered]);
  return <FactorySignInContext.Provider value={value}>{children}</FactorySignInContext.Provider>;
}

/* Sign in is Cowork's primary cyan button, as an enabled Start draws it. */
function SignInButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation('factory');
  return <Button variant="primary" size="sm" className="factory-sign-in" onClick={onClick}>{t('workspace.signIn')}</Button>;
}

/* The side bar's line in place of the Inbox's load line, its groups and its
   Reconnecting line while Factory is signed out: a quiet box with a muted
   dot before its words, as the Reconnecting line draws its own, and Sign in
   under them. */
export function SignedOutInboxLine() {
  const { t } = useTranslation('factoryInbox');
  const signIn = useContext(FactorySignInContext);
  return <div role="status" data-factory-signed-out=""
    className="mx-1 mt-2.5 flex flex-col items-start gap-[9px] rounded-[7px] bg-[color-mix(in_srgb,var(--ink)_5%,transparent)] px-2.5 pt-[9px] pb-2.5 text-[11.5px] leading-[1.5] text-ink-3">
    <p className="m-0 flex items-baseline gap-1.5">
      <span aria-hidden className="relative -top-px size-[7px] shrink-0 rounded-full bg-ink-4" />
      <span>{t('load.signedOut')}</span>
    </p>
    {signIn && <SignInButton onClick={signIn} />}
  </div>;
}

interface SignInLineProps {
  text: string;
  /* Names the words alone, so a control the disabled Start leaves
     focusable can take them as its description. */
  id?: string;
  /* The line's margins, none by default. */
  margin?: string;
}

/* The line under a Start that signing in would turn on: what Start waits
   for, then Sign in beside it. It starts flush with the box above it. The
   space between them keeps the line's text whole, and the flex row draws
   none of it. */
export function SignInLine({ text, id, margin = 'm-0' }: SignInLineProps) {
  const signIn = useContext(FactorySignInContext);
  return <p role="status" className={'flex items-center gap-3 text-[13px] text-ink ' + margin} data-factory-signed-out="">
    <span id={id}>{text}</span>
    {signIn && <>{' '}<SignInButton onClick={signIn} /></>}
  </p>;
}
