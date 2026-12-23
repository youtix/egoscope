import repository from '@data/project/repository.json';

// The folder of the public repository that holds the documentation kept with the code.
const GUIDE_FOLDER = 'tree/main/docs/guide';

/**
 * The address of the documentation that the app links to (TRV-79, CL-IHM-09): the folder
 * `docs/guide/` of the public repository, whose address is data (`data/project/repository.json`)
 * and never written in the code.
 */
export function documentationAddress(): string {
  return new URL(GUIDE_FOLDER, `${repository.url}/`).href;
}
