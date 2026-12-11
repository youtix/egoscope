import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { DefinitionList } from '@/lib/ui';
import { definition } from '@/lib/wording';

import { historicalFacts } from './historical-block-facts';

import type { HistoricalFactsInput } from './historical-block-facts';
import type { ImportWarning } from '@/lib/events';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
// The other event that a shared link names, by its identifier.
const OTHER_EVENT_ID = 42;

/** A warning of the import, of `kind`, with the values that `values` give. */
function warning(
  kind: ImportWarning['kind'],
  values: Partial<Omit<ImportWarning, 'kind'>> = {},
): ImportWarning {
  return {
    importId: 3,
    kind,
    field: null,
    sourceDropCause: null,
    relatedPosition: null,
    relatedPlayerEventId: null,
    ...values,
  };
}

// A historical event with nothing beyond its confidence and precedence, brought by import 7.
const BARE: HistoricalFactsInput = {
  event: {
    researchConfidence: 'high',
    unverifiedNote: null,
    precedence: 'established',
    importWarnings: [],
  },
  trace: {
    originImportNumber: 7,
    sourceImportNumbers: [],
    sources: [
      { sourceId: 11, position: 1, linkStatus: null, spotCheckVerdict: null },
      { sourceId: 12, position: 2, linkStatus: null, spotCheckVerdict: null },
    ],
  },
  type: null,
};

/** The facts of the block for `input`, rendered. */
function shown(input: HistoricalFactsInput) {
  return render(<DefinitionList items={historicalFacts(input)} />);
}

/** The facts, each its label and its value as read, in their order. */
function factsShown(): readonly (readonly [string, string])[] {
  const values = screen.getAllByRole('definition');
  return screen
    .getAllByRole('term')
    .map((term, index) => [term.firstChild?.textContent ?? '', values[index]?.textContent ?? '']);
}

/** The lines of the list fact `label`. */
function lines(label: string): readonly string[] {
  const index = factsShown().findIndex(([term]) => term === label);
  const value = screen.getAllByRole('definition')[index];
  if (value === undefined) {
    throw new Error(`No fact ${label} is shown.`);
  }
  return within(value)
    .getAllByRole('listitem')
    .map((item) => item.textContent);
}

/** The labels of `warnings`, as the block lists them. */
function warningLabels(...warnings: readonly ImportWarning[]): readonly string[] {
  shown({
    ...BARE,
    event: { ...BARE.event, importWarnings: warnings },
    type: { sheet: { name: 'Media storm' } },
  });
  return lines('Import warnings');
}

describe('the facts of the historical block', () => {
  it('[IMP-19] [IMP-31] [IMP-15] [IMP-18] [IMP-17] [IMP-23] shows the confidence, the note, the precedence, the warnings, the imports and the marks of the sources, in that order', () => {
    shown({
      event: {
        researchConfidence: 'medium',
        unverifiedNote: 'The date of the first report could not be checked.',
        precedence: 'uncertain',
        importWarnings: [warning('time_ignored'), warning('confidence_defaulted')],
      },
      trace: {
        originImportNumber: 7,
        sourceImportNumbers: [9, 12],
        sources: [
          { sourceId: 11, position: 1, linkStatus: null, spotCheckVerdict: 'inconsistent' },
          { sourceId: 12, position: 2, linkStatus: 'not_found', spotCheckVerdict: 'consistent' },
          { sourceId: 13, position: 3, linkStatus: null, spotCheckVerdict: null },
        ],
      },
      type: null,
    });

    expect(factsShown()).toStrictEqual([
      ['Research confidence', 'Medium'],
      ['Not verified', 'The date of the first report could not be checked.'],
      ['Precedence', 'Uncertain'],
      ['Import warnings', 'Time ignoredResearch confidence set to low'],
      ['Origin import', 'Import no. 7'],
      ['Imports that added sources', 'Import no. 9Import no. 12'],
      ['Link check', 'Source 2: Not found'],
      ['Spot check', 'Source 1: InconsistentSource 2: Consistent'],
    ]);
    expect(lines('Import warnings')).toStrictEqual([
      'Time ignored',
      'Research confidence set to low',
    ]);
    expect(lines('Imports that added sources')).toStrictEqual(['Import no. 9', 'Import no. 12']);
    expect(lines('Spot check')).toStrictEqual(['Source 1: Inconsistent', 'Source 2: Consistent']);
  });

  it('[IMP-19] [IMP-31] leaves out each part that holds nothing: no note, no warning, no other import and no marked source', () => {
    shown(BARE);

    expect(factsShown()).toStrictEqual([
      ['Research confidence', 'High'],
      ['Precedence', 'Established'],
      ['Origin import', 'Import no. 7'],
    ]);
  });

  it('[IMP-18] writes each precedence, the two that give no counted case included', () => {
    const precedences = (['not_established', 'to_verify'] as const).map((precedence) => {
      const { unmount } = shown({ ...BARE, event: { ...BARE.event, precedence } });
      const value = factsShown()[1]?.[1];
      unmount();
      return value;
    });

    expect(precedences).toStrictEqual(['Not established', 'To verify']);
  });

  it('[IMP-19] [CL-IMP-02] labels each warning of an event with the values it names, a placeholder that starts a label written with a capital', () => {
    expect(
      warningLabels(
        warning('attached_to_surviving_type'),
        warning('type_not_declared_covered'),
        warning('outside_declared_period'),
        warning('possible_statistics', { field: 'description' }),
        warning('source_dropped', { relatedPosition: 3, sourceDropCause: 'home_page' }),
        warning('source_outlet_or_title_missing', { relatedPosition: 2 }),
        warning('confidence_defaulted'),
        warning('context_defaulted'),
        warning('text_too_long_ignored', { field: 'description' }),
        warning('text_quotation_mark_ignored', { field: 'unverified_note' }),
        warning('non_standard_date'),
        warning('time_ignored'),
        warning('possible_citation_marker', { field: 'detail' }),
      ),
    ).toStrictEqual([
      'Attached to the surviving type Media storm',
      'Type not declared as covered',
      'Outside the declared period',
      'May contain statistics or a score',
      'Source 3 dropped: Home page',
      'Outlet or title missing in source 2',
      'Research confidence set to low',
      'Context set to unknown',
      'Description too long, ignored',
      'Quotation mark in unverified note, ignored',
      'Date written in a non-standard form',
      'Time ignored',
      'Possible citation marker in context detail',
    ]);
  });

  it('[IMP-19] names each text that a text warning concerns in its own words, never by its stored key', () => {
    expect(
      warningLabels(
        warning('text_too_long_ignored', { field: 'unverified_note' }),
        warning('text_too_long_ignored', { field: 'detail' }),
        warning('possible_citation_marker', { field: 'description' }),
      ),
    ).toStrictEqual([
      'Unverified note too long, ignored',
      'Context detail too long, ignored',
      'Possible citation marker in description',
    ]);
  });

  it('[IMP-14] [IMP-19] writes the cause of each dropped source', () => {
    const causes = [
      'incomplete_address',
      'disallowed_domain',
      'publication_date_missing',
      'publication_date_malformed',
      'publication_date_in_future',
    ] as const;

    expect(
      warningLabels(
        ...causes.map((sourceDropCause, index) =>
          warning('source_dropped', { relatedPosition: index + 1, sourceDropCause }),
        ),
      ),
    ).toStrictEqual([
      'Source 1 dropped: Not a complete article address',
      'Source 2 dropped: Disallowed domain',
      'Source 3 dropped: Publication date missing',
      'Source 4 dropped: Publication date malformed',
      'Source 5 dropped: Published after the import day',
    ]);
  });

  it('[IMP-17] [IMP-37] writes a shared link as a link to the other event, by reference, around the words of its label', () => {
    // The words before the link and the link itself, in the order of the label.
    expect(
      warningLabels(warning('shared_link', { relatedPlayerEventId: OTHER_EVENT_ID })),
    ).toStrictEqual(['Same link as another event']);
    expect(
      within(screen.getByRole('listitem')).getByRole('link', { name: 'another event' }),
    ).toHaveAttribute('href', `/events/${String(OTHER_EVENT_ID)}`);
  });

  it('[IHM-15] opens the definition of the research confidence and of the precedence from their first label', () => {
    shown(BARE);

    const opened = [
      [
        screen.getByRole('button', { name: 'Research confidence' }),
        definition('researchConfidence'),
      ],
      [screen.getByRole('button', { name: 'Precedence' }), definition('precedence')],
    ] as const;

    for (const [button, { text }] of opened) {
      expect(button).toHaveAttribute('popovertarget', screen.getByText(text, { exact: true }).id);
    }
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules with every part shown', async () => {
    const { container } = shown({
      ...BARE,
      event: {
        ...BARE.event,
        unverifiedNote: 'Not checked.',
        importWarnings: [warning('shared_link', { relatedPlayerEventId: OTHER_EVENT_ID })],
      },
      trace: { ...BARE.trace, sourceImportNumbers: [8] },
    });

    const results = await axe.run(container, WCAG_22_AA);

    expect(results.violations).toStrictEqual([]);
  });

  describe('a warning that lacks what the database guarantees, a bug', () => {
    it.each([
      ['its type', warning('attached_to_surviving_type'), 'its type'],
      ['its cause', warning('source_dropped', { relatedPosition: 1 }), 'its cause'],
      ['its position', warning('source_outlet_or_title_missing'), 'the position of its source'],
      ['its text', warning('text_too_long_ignored'), 'the text it names'],
      ['the other event', warning('shared_link'), 'the other event'],
    ])('is refused without %s', (_what, lacking, named) => {
      expect(() =>
        historicalFacts({ ...BARE, event: { ...BARE.event, importWarnings: [lacking] } }),
      ).toThrow(`A warning or a historical event lacks ${named}, which the database guarantees.`);
    });

    it('is refused for a text that no warning may name, whose key is never shown', () => {
      expect(() =>
        historicalFacts({
          ...BARE,
          event: {
            ...BARE.event,
            importWarnings: [warning('possible_citation_marker', { field: 'outlet' })],
          },
        }),
      ).toThrow('A text warning names the unknown text outlet.');
    });

    it('is refused for an event without its origin import', () => {
      expect(() =>
        historicalFacts({ ...BARE, trace: { ...BARE.trace, originImportNumber: null } }),
      ).toThrow(
        'A warning or a historical event lacks its origin import, which the database guarantees.',
      );
    });
  });
});
