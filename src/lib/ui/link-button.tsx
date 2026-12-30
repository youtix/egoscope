import Link from 'next/link';

import { BUTTON_LABEL_CLASSES, buttonClasses } from './button-styles';

import type { ButtonVariant } from './button-styles';
import type { Route } from 'next';
import type { ReactNode } from 'react';

/** Where a link leads: a route of the app, checked against the routes that exist, or an outside address. */
export type Href<T extends string> = Route<T> | URL;

type AppLinkProps<T extends string> = Readonly<{
  href: Href<T>;
  className: string;
  /** Whether an outside address opens in a new tab, which the page it leaves stays open in. */
  opensOutsideInNewTab?: boolean;
  children: ReactNode;
}>;

// The routes that answer with a file rather than a screen, such as an export.
const ROUTE_HANDLERS = '/api/';

/**
 * A link to a screen of the app, prefetched by Next.js, or a plain one to an outside
 * address or to a route handler, such as a download, which Next.js would otherwise fetch
 * as a screen, ahead of time and again on the click.
 */
function AppLink<T extends string>({
  href,
  className,
  opensOutsideInNewTab = false,
  children,
}: AppLinkProps<T>): ReactNode {
  if (href instanceof URL) {
    return (
      <a
        href={href.href}
        className={className}
        {...(opensOutsideInNewTab && { target: '_blank', rel: 'noopener noreferrer' })}
      >
        {children}
      </a>
    );
  }
  if (href.startsWith(ROUTE_HANDLERS)) {
    return (
      <a href={href} className={className}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={className}>
      {children}
    </Link>
  );
}

export type LinkButtonProps<T extends string> = Readonly<{
  href: Href<T>;
  /** The visible text, which is also the name that screen readers say (IHM-62). */
  label: string;
  variant?: ButtonVariant;
}>;

/**
 * A link that looks like a button, for an action that opens another screen: named
 * by its visible label (IHM-62), on a target a thumb hits comfortably (IHM-61). An
 * outside address, such as the research tool's, opens in a new tab, so that the
 * screen stays where it was (IHM-44).
 */
export function LinkButton<T extends string>({
  href,
  label,
  variant = 'secondary',
}: LinkButtonProps<T>): ReactNode {
  return (
    <AppLink href={href} className={buttonClasses(variant)} opensOutsideInNewTab>
      <span className={BUTTON_LABEL_CLASSES}>{label}</span>
    </AppLink>
  );
}

export type TextLinkProps<T extends string> = Readonly<{
  href: Href<T>;
  /** The visible text, which is also the name that screen readers say (IHM-62). */
  label: string;
}>;

/**
 * A link inside text, to the screen of a cited object (IHM-17) or to an outside
 * source: underlined, so that it differs from the text around it by more than its
 * color (IHM-61).
 */
export function TextLink<T extends string>({ href, label }: TextLinkProps<T>): ReactNode {
  return (
    <AppLink
      href={href}
      className="font-medium text-accent underline underline-offset-4 hover:decoration-2"
    >
      {label}
    </AppLink>
  );
}
