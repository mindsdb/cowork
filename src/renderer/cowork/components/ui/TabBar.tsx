/* Adapted from PWA UI TabBar.
MIT License

Copyright (c) 2026 PWA UI contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
import * as React from "react";
import { useRender } from "@base-ui/react/use-render";

import { cn } from "../../lib/cn";

export function TabBarRoot({ className, ...props }: React.ComponentPropsWithoutRef<"nav">) {
  return (
    <nav
      aria-label="Primary"
      data-slot="tab-bar"
      className={cn("grid shrink-0 auto-cols-fr grid-flow-col items-center gap-1 border-solid border-x-0 border-b-0 border-t border-line bg-surface px-2 py-1.5", className)}
      {...props}
    />
  );
}

export interface TabBarItemState extends Record<string, unknown> {
  active: boolean;
}

export type TabBarItemProps = Omit<useRender.ComponentProps<"button", TabBarItemState>, "children" | "className" | "ref"> & {
  className?: string | ((state: TabBarItemState) => string | undefined);
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  badge?: React.ReactNode;
  badgeLabel?: string;
  href?: string;
  ref?: React.Ref<HTMLElement>;
};

export function TabBarItem({ icon, label, active = false, badge, badgeLabel, href, render, ref, className, ...props }: TabBarItemProps) {
  const content = (
    <>
      <span className="relative flex size-5 shrink-0 items-center justify-center [&>svg]:size-full">
        {icon}
        {badge != null ? (
          <span className="absolute -right-2.5 -top-1 min-w-4 rounded-full bg-destructive px-1 text-center text-[0.6rem] font-bold leading-4 text-destructive-foreground">
            <span aria-hidden={badgeLabel ? true : undefined}>{badge}</span>
            {badgeLabel ? <span className="sr-only">{badgeLabel}</span> : null}
          </span>
        ) : null}
      </span>
      <span className="max-w-full truncate text-[11px] font-medium leading-none">{label}</span>
    </>
  );
  const baseClassName = "flex min-h-12 min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border-0 bg-transparent text-ink-3 transition-transform duration-150 active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100";
  const classes = cn(baseClassName, typeof className === "function" ? className({ active }) : className);

  return useRender<TabBarItemState, HTMLElement>({
    defaultTagName: href ? "a" : "button",
    render,
    ref,
    state: { active },
    props: {
      ...(render || href ? {} : { type: "button" }),
      ...(href ? { href } : {}),
      ...props,
      "aria-label": props["aria-label"] ?? (badgeLabel ? `${label}, ${badgeLabel}` : undefined),
      "aria-current": active ? "page" : undefined,
      "data-slot": "tab-bar-item",
      className: classes,
      children: content,
    },
  });
}

export const TabBar = Object.assign(TabBarRoot, { Item: TabBarItem });
