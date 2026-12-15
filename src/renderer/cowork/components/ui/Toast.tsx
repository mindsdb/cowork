// `<ToastProvider>` + `<Toast>` — the app's one transient-notification
// system, built on Base UI's Toast (@base-ui/react/toast).
//
// Why a library here: the app had three independent toast-shaped things —
// this component (single-message only, always auto-dismissing), and a
// hand-rolled multi-item stack in App.jsx for OAuth refresh errors (which
// needed simultaneous, independently-dismissible, non-auto-dismissing
// notifications — capabilities this component didn't have). Base UI's
// Toast is built around exactly that: a Provider + `useToastManager()`
// hook that manages a real queue (add/close/update/promise, per-toast
// `timeout` including `0` for "stays until dismissed", upsert-by-id).
// We only own the skin.
//
// Mount ONCE near the app root:
//   <ToastProvider>
//     <App />
//   </ToastProvider>
// Then, from any descendant:
//   const toastManager = useToastManager();
//   toastManager.add({ title: 'Saved.', type: 'success' });
//   toastManager.add({ id: 'oauth-x', title: '…', type: 'danger', timeout: 0 });
//   toastManager.update('oauth-x', { title: 'Reconnected.', type: 'success', timeout: 5000 });
//   toastManager.add({ title: '…', actionProps: { children: 'Open', onClick } });
//
// type: 'success' | 'danger' | 'warning' | undefined (neutral).
//
// Styling follows the authoring convention (cn + Tailwind + data-attribute
// variants). No cva here on purpose: the type variants are driven by Base
// UI's `data-type` attribute on the toast, not a component prop.

// NOTE: @base-ui/react/toast only exports the `Toast` namespace at
// runtime (`export * as Toast from ...`) — `useToastManager` is a member
// of that namespace, not a separate top-level export, even though its
// .d.ts is listed alongside the others (`export type *` is type-only).
import type { ReactNode } from 'react';
import { Toast as BaseToast } from '@base-ui/react/toast';
import { Check, TriangleAlert, CircleAlert, X } from 'lucide-react';
import { Icon } from './Icon';
import { cn } from '../../lib/cn';
import { useTranslation } from '../../../lib/i18n';
import { useNativeOverlay } from '../../lib/nativeOverlay';

export const useToastManager = BaseToast.useToastManager;

const CHECK = <Icon of={Check} size={14} />;
const WARNING_TRIANGLE = <Icon of={TriangleAlert} size={14} />;
const ALERT_CIRCLE = <Icon of={CircleAlert} size={14} />;
const CLOSE_X = <Icon of={X} size={12} />;

const TYPE_ICON: Record<string, ReactNode> = { success: CHECK, warning: WARNING_TRIANGLE, danger: ALERT_CIRCLE };

// A toast's action: underlined text in the toast's own color. A toast that
// carries more than one action draws each of its buttons with this class.
export const TOAST_ACTION_CLASS = 'shrink-0 bg-transparent border-0 p-0 cursor-pointer font-body text-[13px] font-medium underline underline-offset-2 text-current hover:opacity-80';

// Mount once, near the app root. Renders the portal + viewport that every
// `useToastManager().add(...)` call from any descendant surfaces into.
// Position: bottom-right — consolidates what were three different
// positions across the old call sites (top-center, top-right, bottom-right)
// into one, since a single global viewport can only have one placement.
// Base UI defaults to a limit of three and marks older toasts inert once the
// limit is exceeded. That is unsafe for this app because persistent OAuth
// errors share the viewport with transient notifications: a fourth toast
// could otherwise leave an OAuth error visible but without a working dismiss
// button. The pre-Base-UI stacks were unlimited, so preserve that behavior at
// the app provider while still allowing a caller to opt into a finite limit.
export function ToastProvider({
  children,
  limit = Number.POSITIVE_INFINITY,
}: {
  children?: ReactNode;
  limit?: number;
}) {
  return (
    <BaseToast.Provider limit={limit}>
      {children}
      <BaseToast.Portal>
        <BaseToast.Viewport className="fixed bottom-5 right-5 z-[2000] flex flex-col-reverse gap-2 max-w-[420px] outline-none [WebkitAppRegion:no-drag]">
          <ToastList />
        </BaseToast.Viewport>
      </BaseToast.Portal>
    </BaseToast.Provider>
  );
}

/* A shown toast counts as an overlay, so the desktop browser pane's native
   view, which draws above the page, steps aside while it shows. */
function ToastList() {
  const { toasts } = useToastManager();
  useNativeOverlay(toasts.length > 0);
  return toasts.map((toast) => <ToastBubble key={toast.id} toast={toast} />);
}

// The Base UI toast object carries app-defined fields (title/description/type)
// under a broad generic; typed `any` here rather than fighting those generics.
function ToastBubble({ toast }: { toast: any }) {
  const { t } = useTranslation('shell');
  const icon = toast.type ? TYPE_ICON[toast.type] : undefined;
  return (
    <BaseToast.Root
      toast={toast}
      className={cn(
        'relative flex items-center gap-[10px] rounded-[10px] border px-4 py-[10px]',
        'font-body text-[13px] shadow-sh-popup bg-surface border-line text-ink',
        '[transition:opacity_var(--dur-popover-in)_ease-out,transform_var(--dur-popover-in)_ease-out]',
        'data-[starting-style]:opacity-0 data-[starting-style]:translate-y-2',
        'data-[ending-style]:opacity-0 data-[ending-style]:duration-popover-out',
        // Tailwind's opacity modifier (bg-x/10) only works when the color
        // is a literal value it can see at build time — danger/warning are
        // `var(--x)` references, so it silently produces no rule at all.
        // The config's dedicated -bg/-border tokens exist for exactly this
        // (already pre-mixed, no opacity modifier needed, and theme-aware
        // — unlike `success`, which is a literal hex specifically so its
        // opacity modifier *would* resolve, but at the cost of staying the
        // same color in both themes).
        // In dark mode those -bg tokens are translucent tints, so the toast
        // would show whatever it floats over. Paint the tint as a gradient
        // layer over the opaque bg-surface color instead of replacing it.
        'data-[type=success]:border-success-border data-[type=success]:[background-image:linear-gradient(var(--success-bg),var(--success-bg))] data-[type=success]:text-ink-2',
        'data-[type=warning]:border-warning-border data-[type=warning]:[background-image:linear-gradient(var(--warning-bg),var(--warning-bg))] data-[type=warning]:text-warning',
        'data-[type=danger]:border-danger-border data-[type=danger]:[background-image:linear-gradient(var(--danger-bg),var(--danger-bg))] data-[type=danger]:text-danger',
      )}
    >
      {icon && <span className="shrink-0 inline-flex">{icon}</span>}
      {/* The title and the description stack in one column that takes the
          row's free width. Side by side, a sentence-long description took
          its own width first and squeezed the title to a word per line. */}
      <div className="flex-1 min-w-0 flex flex-col gap-[2px]">
        <BaseToast.Title className="m-0 text-[13px] font-medium leading-snug">
          {toast.title}
        </BaseToast.Title>
        {toast.description && (
          <BaseToast.Description className="m-0 text-ink-3 text-[12px] leading-snug">{toast.description}</BaseToast.Description>
        )}
      </div>
      {/* Renders nothing unless the toast carries actionProps. */}
      <BaseToast.Action className={TOAST_ACTION_CLASS} />
      <BaseToast.Close
        aria-label={t('ui.toast.dismiss')}
        className="shrink-0 inline-flex items-center justify-center bg-transparent border-0 p-0 cursor-pointer opacity-70 hover:opacity-100"
      >
        {CLOSE_X}
      </BaseToast.Close>
    </BaseToast.Root>
  );
}

export default ToastProvider;
