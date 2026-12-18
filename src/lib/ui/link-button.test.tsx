import { fireEvent, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { LinkButton, TextLink } from './link-button';

import type { ComponentProps } from 'react';

// The addresses given to the link of the app's router, which Next.js prefetches and
// fetches as screens; the real link still renders each of them.
const { routed } = vi.hoisted(() => ({ routed: new Set<string>() }));
vi.mock(import('next/link'), async (importOriginal) => {
  const original = await importOriginal();
  const RouterLink = original.default;
  const recorded = (props: ComponentProps<typeof RouterLink>) => {
    routed.add(typeof props.href === 'string' ? props.href : (props.href.pathname ?? ''));
    return createElement(RouterLink, props);
  };
  return { ...original, default: Object.assign(recorded, RouterLink) };
});

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

// An outside address, such as the research tool's (IHM-44).
const RESEARCH_TOOL = new URL('https://research.example/new');

describe('LinkButton', () => {
  it('[IHM-62] is a link named by its visible label, to a route of the app', () => {
    render(<LinkButton href="/" label="Open Home" variant="primary" />);

    expect(screen.getByRole('link', { name: 'Open Home' })).toHaveAttribute('href', '/');
  });

  it('[IHM-44] leads to an outside address, in a new tab that cannot reach back to the screen', () => {
    render(<LinkButton href={RESEARCH_TOOL} label="Open the research tool" />);

    const link = screen.getByRole('link', { name: 'Open the research tool' });
    expect(link).toHaveAttribute('href', 'https://research.example/new');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('[IHM-44] opens a route of the app in the same tab', () => {
    render(<LinkButton href="/" label="Open Home" />);

    expect(screen.getByRole('link', { name: 'Open Home' })).not.toHaveAttribute('target');
  });

  it('[TRV-49] leads to a download of a route handler as a plain link, which the browser follows itself, and to a screen through the router', () => {
    render(
      <>
        <LinkButton href="/api/exports/journal?from=2026-11-01&to=2026-11-30" label="Export" />
        <LinkButton href="/journal" label="Open the journal" />
      </>,
    );
    const link = screen.getByRole('link', { name: 'Export' });

    expect(link).toHaveAttribute('href', '/api/exports/journal?from=2026-11-01&to=2026-11-30');
    // The app's router takes a click on a link to a screen; the browser keeps this one.
    expect(fireEvent.click(link)).toBe(true);
    expect([...routed]).toContain('/journal');
    expect([...routed]).not.toContain('/api/exports/journal?from=2026-11-01&to=2026-11-30');
  });
});

describe('TextLink', () => {
  it('[IHM-62] opens an outside address in the same tab', () => {
    render(<TextLink href={RESEARCH_TOOL} label="the source" />);

    expect(screen.getByRole('link', { name: 'the source' })).not.toHaveAttribute('target');
  });

  it('[IHM-62] is a link named by its visible label, inside text', () => {
    render(
      <p>
        Read <TextLink href={RESEARCH_TOOL} label="the source" /> first.
      </p>,
    );

    expect(screen.getByRole('link', { name: 'the source' })).toHaveAttribute(
      'href',
      'https://research.example/new',
    );
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules, with link buttons of every variant', async () => {
    const { container } = render(
      <div>
        <p>
          Back to <TextLink href="/" label="Home" />.
        </p>
        <LinkButton href="/" label="Main" variant="primary" />
        <LinkButton href="/" label="Other" />
        <LinkButton href="/" label="Delete" variant="danger" />
        <LinkButton href="/" label="Later" variant="quiet" />
      </div>,
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
