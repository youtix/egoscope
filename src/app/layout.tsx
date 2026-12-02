import './globals.css';

import { sentence } from '@/lib/wording';

import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  description:
    'A personal tool that tests whether NBA players perform differently after a public event touching their ego.',
  // TRV-58: the application asks search engines not to index it.
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  colorScheme: 'light dark',
};

/** Root layout: the entry point of the user interface, shared by every page. */
export default function RootLayout({ children }: Readonly<{ children: ReactNode }>): ReactNode {
  return (
    <html lang="en">
      <body className="min-h-dvh bg-canvas text-ink antialiased">
        {/*
          The one title of every document (IHM-61, WCAG 2.4.2 "Page Titled"), which React
          hoists into the head. Unlike the guide's advice, it is no title of the Metadata
          API: Next.js streams that one in after the head and removes it at each client
          navigation until the next one arrives, a moment when the screen reader's
          announcement of the new screen finds no title. No navigation remounts the root
          layout, so this element stays in the document from its first bytes, and with a
          single title there is nothing to de-duplicate.
        */}
        <title>{sentence('crossCutting.appName')}</title>
        {children}
      </body>
    </html>
  );
}
