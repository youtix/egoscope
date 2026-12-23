// The rows of one collection run (COL-13, COL-15, TRV-30): its row, and the rows of the runs
// that it resumes after an interruption, since the scheduler writes a resumption as a new row.
// The rows of one pass may hold several runs, an on-demand run after a scheduled one say
// (CL-COL-20), each of which reads every source once.
import 'server-only';

import { sql } from 'drizzle-orm';

import type { SQL } from 'drizzle-orm';

// The run that `run` resumes, in the form that the scheduler writes a resumption (TRV-30,
// `resumptionOf` of `@/lib/scheduler`): the task's previous started run, by start then id,
// when it was closed as `interrupted` and `run` has its pass and its parent. A resumption does
// not point at the run it resumes: its parent is that run's own parent. A run that ended in any
// other way is a run of its own, and the run after it resumes nothing.
const RESUMED_RUN = sql`(
  select previous.id from (
    select earlier.id, earlier.result, earlier.pass_id, earlier.parent_run_id
      from task_runs as earlier
      where earlier.task_key = run.task_key
        and (earlier.started_at, earlier.id) < (run.started_at, run.id)
      order by earlier.started_at desc, earlier.id desc
      limit 1
  ) as previous
  where previous.result = 'interrupted'
    and previous.pass_id = run.pass_id
    and previous.parent_run_id is not distinct from run.parent_run_id
)`;

/**
 * The ids of the rows of the run whose row is `taskRunId`, as a subquery (COL-13, COL-15,
 * TRV-30): that row and, step by step back in time, each interrupted row that it resumes, so
 * that a run reads each source once across its resumptions while another run of the same pass
 * reads every source again (CL-COL-20). Each step goes back in time, so the chain never loops.
 */
export const runChain = (taskRunId: number): SQL<number> => sql<number>`(
  with recursive chain(id, up) as (
    select run.id, ${RESUMED_RUN} from task_runs as run where run.id = ${taskRunId}
    union
    select run.id, ${RESUMED_RUN}
      from task_runs as run
      join chain on run.id = chain.up
  )
  select id from chain
)`;
