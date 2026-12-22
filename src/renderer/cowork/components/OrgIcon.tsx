/**
 * An organization's icon in the org switcher and account menu:
 * from /hub/org-icons, else the Keycloak org attribute `brand_icon_url`, when
 * it is an https URL on the auth host (or, on desktop, main's data URI);
 * else, and when the image fails to load, a tile with the org's first letter.
 */
import { useState } from 'react';
import { trustedBrandImageUrl } from '../../lib/orgBranding';

export function orgInitial(label: string | null | undefined): string {
  const first = Array.from((label || '').trim())[0];
  return first ? first.toLocaleUpperCase() : '?';
}

const BRAND_DATA_URI = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

/**
 * The icon to show, or null: an https URL on the auth host, or (desktop,
 * after main downloaded it) a PNG, JPEG or WebP data URI. A root-relative or
 * any other URL is never rendered.
 */
export function trustedOrgIcon(iconUrl: unknown): string | null {
  if (typeof iconUrl === 'string' && BRAND_DATA_URI.test(iconUrl)) return iconUrl;
  return trustedBrandImageUrl(iconUrl);
}

type OrgIconProps = {
  iconUrl?: string | null;
  label?: string | null;
  size?: number;
  fallback?: boolean;
  muted?: boolean;
};

// `muted`: the organization being left, beside the one being entered.
export function OrgIcon({ iconUrl, label, size = 16, fallback = true, muted = false }: OrgIconProps) {
  const src = trustedOrgIcon(iconUrl);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const box = { width: size, height: size, borderRadius: Math.max(4, Math.round(size / 5)) };
  if (src && failedSrc !== src) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden="true"
        referrerPolicy="no-referrer"
        onError={() => setFailedSrc(src)}
        className={`shrink-0 object-cover${muted ? ' opacity-60' : ''}`}
        style={box}
        data-testid="org-icon-image"
      />
    );
  }
  if (!fallback) return null;
  return (
    <span
      aria-hidden="true"
      className={`shrink-0 inline-flex items-center justify-center font-bold select-none ${muted
        ? 'text-ink-3 bg-surface-3'
        : 'text-accent bg-[color-mix(in_srgb,var(--accent)_18%,var(--surface))]'}`}
      style={{ ...box, fontSize: Math.max(10, Math.round(size * 0.45)) }}
      data-testid="org-icon-initial"
    >
      {orgInitial(label)}
    </span>
  );
}
