// The chain of runs that one entry of the detection journal counts (DET-55, CL-DET-25): a run
// that the scheduler resumed after an interruption (TRV-30) adds to the entry of the first run.
import 'server-only';

import { sql } from 'drizzle-orm';

import type { SQL } from 'drizzle-orm';

// The run that `run` continues, in the form that the scheduler writes a resumption (TRV-30): the
// task's previous started run, by start then id, when it was cut off (`interrupted`) and `run`
// has its pass and its parent, which `resumptionOf` of the scheduler copies. A resumption does not
// point at the run it continues: its `parent_run_id` is that run's own parent, the run of the task
// that it is chained after (TRV-26), if any. A run that nothing continues has none, and the purge
// of the run that it continued makes it the first of its chain.
const CONTINUED_RUN = sql`(
  select previous.id from (
    select * from task_runs as earlier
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
 * The id of the first run of the chain of resumptions that ends in `taskRunId`, or of the run
 * itself when nothing it continues: the run whose entry the whole chain adds to (DET-55,
 * CL-DET-25). Each step goes back in time, so the chain never loops (UNION would stop it if it did).
 */
export const rootOfChain = (taskRunId: number): SQL<number> => sql<number>`(
  with recursive chain(id, up) as (
    select run.id, ${CONTINUED_RUN} from task_runs as run where run.id = ${taskRunId}
    union
    select run.id, ${CONTINUED_RUN}
      from task_runs as run
      join chain on run.id = chain.up
  )
  select id from chain where up is null
)`;
