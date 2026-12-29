// The sets of glossary section 4.1 that the import and the historical events it saves show
// (06 Research-result import), in the shape of `VALUE_LABELS`, which takes them whole: each
// set by the glossary's type name, with the UI label of each value in the order of its
// table. They sit in a file of their own so that value-labels.ts stays within its size.

/** The sets of glossary section 4.1 of the historical imports, by type name: code value, UI label. */
export const IMPORT_VALUE_LABELS = {
  ImportMode: [
    ['first_import', 'First import'],
    ['addition', 'Add to existing'],
    ['replacement', 'Replace existing'],
  ],
  ImportOutcome: [
    ['added', 'Added'],
    ['added_with_warning', 'Added with warning'],
    ['duplicate_not_added', 'Duplicate, not added'],
    ['ignored', 'Ignored'],
    ['refused', 'Refused'],
    ['not_recorded_sensitive_data', 'Not recorded: sensitive data'],
  ],
  Precedence: [
    ['established', 'Established'],
    ['uncertain', 'Uncertain'],
    ['not_established', 'Not established'],
    ['to_verify', 'To verify'],
  ],
  ResearchConfidence: [
    ['high', 'High'],
    ['medium', 'Medium'],
    ['low', 'Low'],
  ],
  HistoricalEventDeletionReason: [
    ['inaccurate_fact_or_false_source', 'Inaccurate fact or false source'],
    ['outside_type_criteria', "Outside the type's criteria"],
    ['duplicate', 'Duplicate'],
    ['other', 'Other'],
  ],
  ImportWarningKind: [
    ['attached_to_surviving_type', 'Attached to the surviving type {type}'],
    ['type_not_declared_covered', 'Type not declared as covered'],
    ['outside_declared_period', 'Outside the declared period'],
    ['possible_statistics', 'May contain statistics or a score'],
    ['source_dropped', 'Source {n} dropped: {cause}'],
    ['source_outlet_or_title_missing', 'Outlet or title missing in source {n}'],
    ['confidence_defaulted', 'Research confidence set to low'],
    ['context_defaulted', 'Context set to unknown'],
    ['text_too_long_ignored', '{field} too long, ignored'],
    ['text_quotation_mark_ignored', 'Quotation mark in {field}, ignored'],
    ['shared_link', 'Same link as {event}'],
    ['non_standard_date', 'Date written in a non-standard form'],
    ['time_ignored', 'Time ignored'],
    ['possible_citation_marker', 'Possible citation marker in {field}'],
    ['player_name_differs', "Player name differs from the request's"],
    [
      'other_request_to_do',
      'This player has another request to do, {reference}, which this import does not change.',
    ],
    ['format_or_version_missing', 'Format or version missing: version 1.0 assumed'],
    ['version_normalized', 'Format version read as 1.0'],
    ['lists_missing', 'Leads or limitations missing, taken as empty'],
    ['declared_type_not_requested', 'Declared type not in the request, ignored'],
    ['covered_period_clamped', 'Covered period brought back to the requested period'],
    ['covered_period_time_ignored', 'Time ignored in the covered period'],
    ['covered_type_repeated', 'Covered type listed more than once'],
    ['unknown_fields', 'Unknown fields ignored'],
    ['events_not_sorted', 'Events not sorted'],
    ['lead_ignored', 'Lead {n} ignored'],
    ['limitation_ignored', 'Limitation {n} ignored'],
    ['limitation_citation_marker', 'Possible citation marker in limitation {n}'],
  ],
  SourceDropCause: [
    ['incomplete_address', 'Not a complete article address'],
    ['home_page', 'Home page'],
    ['disallowed_domain', 'Disallowed domain'],
    ['publication_date_missing', 'Publication date missing'],
    ['publication_date_malformed', 'Publication date malformed'],
    ['publication_date_in_future', 'Published after the import day'],
  ],
  SpotCheckVerdict: [
    ['consistent', 'Consistent'],
    ['inconsistent', 'Inconsistent'],
    ['inaccessible', 'Inaccessible'],
  ],
  PossibleDuplicateAnswer: [
    ['same_fact', 'Same fact'],
    ['distinct_facts', 'Distinct facts'],
    ['keep_as_distinct', 'Distinct events'],
  ],
} as const;
