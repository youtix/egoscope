import { render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { StatusPill } from '@/lib/ui';

import { ServiceStatusPill } from './service-status-pill';

describe('ServiceStatusPill', () => {
  it.each([
    ['normal', 'Normal', 'success'],
    ['degraded', 'Degraded', 'warning'],
    ['unavailable', 'Unavailable', 'danger'],
    [null, 'Unknown', 'neutral'],
  ] as const)(
    '[TRV-46] [IHM-61] writes the status %s as "%s" and marks it with the tone %s',
    (status, label, tone) => {
      const { container } = render(<ServiceStatusPill status={status} />);

      expect(screen.getByText(label)).toBeVisible();
      expect(container).toContainHTML(
        renderToStaticMarkup(<StatusPill label={label} tone={tone} />),
      );
    },
  );
});
