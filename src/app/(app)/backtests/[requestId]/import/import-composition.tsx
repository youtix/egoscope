'use client';

import { ImportScreen } from './import-screen';
import { PreviewView } from './preview-view';

import type { ImportScreenProps } from './import-screen';
import type { ShownPreview } from './queries';
import type { ReactNode } from 'react';

type ImportCompositionProps = Omit<ImportScreenProps<ShownPreview>, 'renderPreview'>;

/**
 * The import screen with its preview (IHM-28, IHM-29): the one place that knows both the
 * container, which carries a result from its paste to its save, and the preview that it
 * shows. A Server Component cannot pass the function that joins them.
 */
export function ImportComposition(props: ImportCompositionProps): ReactNode {
  return (
    <ImportScreen
      {...props}
      renderPreview={(shown, flow) => <PreviewView {...shown} {...flow} />}
    />
  );
}
