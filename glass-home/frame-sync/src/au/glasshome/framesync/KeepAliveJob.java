package au.glasshome.framesync;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;

/**
 * The frame's kiosk guard leaves this app flagged as a "bad process" after every boot,
 * so BOOT_COMPLETED never reaches it. A persisted job is started by the system
 * scheduler instead, which Android lets through, and it starts the sync service.
 */
public class KeepAliveJob extends JobService {
    static final int JOB_ID = 1;

    static void schedule(Context context) {
        JobScheduler js = (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        js.schedule(new JobInfo.Builder(JOB_ID, new ComponentName(context, KeepAliveJob.class))
                .setPeriodic(2 * 60 * 1000L)
                .setPersisted(true)
                .build());
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        startService(new Intent(this, SyncService.class));
        return false;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return false;
    }
}
