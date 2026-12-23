'use client';

import { useSearchParams } from 'next/navigation';

import {
  Button,
  Card,
  DefinitionList,
  Disclosure,
  EmptyState,
  GlossaryTerm,
  LinkButton,
  PagedList,
  Pagination,
  Skeleton,
  StatusPill,
  Table,
  Tabs,
} from '@/lib/ui';

import type { ReactNode } from 'react';

// The lines of text that the sample placeholder stands for.
const SAMPLE_LINES = 4;

const COLUMNS = [
  { key: 'name', header: 'Name' },
  { key: 'language', header: 'Language' },
  { key: 'count', header: 'Count', numeric: true },
];

const ROWS = [
  { key: 'first', cells: { name: 'Harbor Gazette', language: 'English', count: '1,204' } },
  { key: 'second', cells: { name: 'Courrier du Sport', language: 'French', count: '87' } },
];

// The parameters of the two lists' filters on the gallery's own address.
const PARAMS = { state: 'state', search: 'q', closedState: 'closedState' } as const;

const STATES = {
  kind: 'choice',
  label: 'State',
  options: [
    { value: 'open', label: 'Open' },
    { value: 'closed', label: 'Closed' },
  ],
} as const;

const ITEMS = [
  {
    key: 'first',
    content: (
      <Card title="First sample" headingLevel="h3">
        <p>An item of the list.</p>
      </Card>
    ),
  },
  {
    key: 'second',
    content: (
      <Card title="Second sample" headingLevel="h3">
        <p>Another item.</p>
      </Card>
    ),
  },
];

/**
 * Cards, one titled by the first label of a glossary term, record facts (one of whose
 * terms is the first label of a glossary term), each term opening its definition, a
 * disclosure, the empty state and the loading placeholder.
 */
export function BlockSamples(): ReactNode {
  return (
    <div className="flex flex-col gap-4">
      <Card title="A card" headingLevel="h3" actions={<Button label="Card action" />}>
        <DefinitionList
          items={[
            { term: <GlossaryTerm term="followedPlayer" />, key: 'player', details: 'Kade Orrin' },
            { term: 'Name', details: 'Harbor Gazette' },
            { term: 'State', details: <StatusPill label="Open" tone="success" /> },
            {
              term: 'A longer term that wraps',
              details: 'A value long enough to wrap on a phone held upright.',
            },
          ]}
        />
      </Card>
      <Card title={<GlossaryTerm term="event" label="Events" />} headingLevel="h3">
        <p>Two events of the sample player.</p>
      </Card>
      <Disclosure summary="Show the detail of the sample">
        <p>The detail of the sample, shown on demand.</p>
      </Disclosure>
      <EmptyState
        title="Nothing here yet"
        reason="Samples appear once one is added."
        action={<LinkButton href="/" label="Add a sample" variant="primary" />}
        headingLevel="h3"
      />
      <Skeleton label="Loading the samples" lines={SAMPLE_LINES} />
    </div>
  );
}

/**
 * The table, the tabs, the paged list with its filter and its pages, the first and
 * the last slice of a list, and an empty list. The filters show what the gallery's
 * address applies.
 */
export function ListSamples(): ReactNode {
  const params = useSearchParams();
  const state = params.get(PARAMS.state) ?? 'open';
  const search = params.get(PARAMS.search) ?? '';
  const closedState = params.get(PARAMS.closedState) ?? 'closed';
  return (
    <div className="flex flex-col gap-6">
      <Table caption="Sample sources" columns={COLUMNS} rows={ROWS} />
      <Tabs
        label="Sample panels"
        items={[
          { value: 'one', label: 'First panel', panel: <p>The first panel.</p> },
          { value: 'two', label: 'Second panel', panel: <p>The second panel.</p> },
        ]}
      />
      <PagedList
        label="Samples"
        filter={{
          path: '/dev/ui',
          fields: [
            { ...STATES, name: PARAMS.state, value: state },
            { kind: 'search', label: 'Search by name', name: PARAMS.search, value: search },
          ],
          applyLabel: 'Apply',
        }}
        items={ITEMS}
        emptyState={null}
        pagination={
          <Pagination
            label="Pages of the samples"
            status="Page 2 of 3"
            previous={{ href: '/dev/ui?page=1', label: 'Previous page' }}
            next={{ href: '/dev/ui?page=3', label: 'Next page' }}
          />
        }
      />
      <Pagination
        label="The first slice"
        status="Page 1 of 3"
        next={{ href: '/dev/ui?page=2', label: 'Next page' }}
      />
      <Pagination
        label="The last slice"
        status="Page 3 of 3"
        previous={{ href: '/dev/ui?page=2', label: 'Previous page' }}
      />
      <PagedList
        label="Closed samples"
        filter={{
          path: '/dev/ui',
          fields: [{ ...STATES, name: PARAMS.closedState, value: closedState }],
          applyLabel: 'Apply',
        }}
        items={[]}
        emptyState={
          <EmptyState
            title="No closed sample"
            reason="Samples close once their work is done."
            headingLevel="h3"
          />
        }
      />
    </div>
  );
}
