// The public API of the scheduled work (module map, section 2.6): one slot per file that the
// plan gives the module, with the operations it exports. A task adds its exports in its own
// file's slot only (section 9).

// registry.ts: registry
export { registry } from './registry';
export type { HandlerTable, TaskHandlers } from './registry';

// run-check.ts: runCheckAtOpening
export { runCheckAtOpening } from './run-check';

// installation-check.ts: checkInstallation (TRV-47)
export { checkInstallation } from './installation-check';
export type { InstallationCheck, ServiceCheck } from './installation-check';
