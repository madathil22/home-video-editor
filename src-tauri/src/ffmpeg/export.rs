use std::collections::HashMap;
use std::sync::Arc;

use anyhow::{anyhow, Result};
use parking_lot::Mutex;
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tokio::sync::Semaphore;

use super::progress::ProgressParser;
use super::{command, tail, FFMPEG};

/// Number of chunk jobs run concurrently when hardware encoding (NVENC) is used.
pub const GPU_CHUNK_CONCURRENCY: usize = 2;

/// Rendering the chunks is the bulk of the work; the concat pass only copies
/// video and re-encodes one audio track, so it gets the final slice.
const RENDER_SHARE: f64 = 0.92;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgressEvent {
    pub fraction: f64,
    pub out_time: f64,
    pub total_duration: f64,
    pub speed: f64,
    pub fps: f64,
    pub eta_secs: Option<f64>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExportDoneEvent {
    pub output_path: String,
    pub cancelled: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExportErrorEvent {
    pub message: String,
}

#[derive(Default)]
struct ExportStateInner {
    children: Mutex<HashMap<usize, CommandChild>>,
    cancelled: Mutex<bool>,
    /// Set when a parallel worker fails so sibling workers stop promptly
    /// without marking the export as user-cancelled.
    aborted: Mutex<bool>,
    /// A chunked export runs multiple ffmpeg processes (some concurrently, then
    /// concat), so between jobs there may briefly be no child. This keeps the
    /// export visible as running for the whole sequence.
    active: Mutex<bool>,
}

/// Holds the running export's active ffmpeg processes so all of them can be
/// cancelled from the UI.
#[derive(Default, Clone)]
pub struct ExportState {
    inner: Arc<ExportStateInner>,
}

impl ExportState {
    pub fn is_running(&self) -> bool {
        *self.inner.active.lock() || !self.inner.children.lock().is_empty()
    }

    pub fn cancel(&self) -> Result<()> {
        if !self.is_running() {
            return Err(anyhow!("no export is running"));
        }
        *self.inner.cancelled.lock() = true;
        self.kill_all_children()
    }

    fn abort_all(&self) {
        *self.inner.aborted.lock() = true;
        let _ = self.kill_all_children();
    }

    fn kill_all_children(&self) -> Result<()> {
        let children = std::mem::take(&mut *self.inner.children.lock());
        let mut first_err = None;
        for (_, child) in children {
            if let Err(e) = child.kill() {
                if first_err.is_none() {
                    first_err = Some(anyhow!("could not stop the export: {e}"));
                }
            }
        }
        match first_err {
            Some(e) => Err(e),
            None => Ok(()),
        }
    }

    fn try_begin(&self) -> Result<()> {
        let mut active = self.inner.active.lock();
        if *active || !self.inner.children.lock().is_empty() {
            return Err(anyhow!("An export is already running."));
        }
        *self.inner.cancelled.lock() = false;
        *self.inner.aborted.lock() = false;
        *active = true;
        Ok(())
    }

    fn register_child(&self, id: usize, child: CommandChild) -> bool {
        let mut children = self.inner.children.lock();
        if self.is_stopped() {
            drop(children);
            let _ = child.kill();
            return false;
        }
        children.insert(id, child);
        true
    }

    fn unregister_child(&self, id: usize) {
        self.inner.children.lock().remove(&id);
    }

    fn is_cancelled(&self) -> bool {
        *self.inner.cancelled.lock()
    }

    fn is_stopped(&self) -> bool {
        *self.inner.cancelled.lock() || *self.inner.aborted.lock()
    }
}

/// Aggregates progress across concurrently running chunk jobs so the reported
/// `out_time` and `fraction` never jump backwards and `speed`/`fps` reflect
/// combined throughput.
pub struct ProgressTracker {
    job_durations: Vec<f64>,
    job_out_times: Vec<f64>,
    job_speeds: Vec<f64>,
    job_fps: Vec<f64>,
    total_duration: f64,
}

impl ProgressTracker {
    pub fn new(job_durations: Vec<f64>, total_duration: f64) -> Self {
        let n = job_durations.len();
        Self {
            job_durations,
            job_out_times: vec![0.0; n],
            job_speeds: vec![0.0; n],
            job_fps: vec![0.0; n],
            total_duration,
        }
    }

    pub fn update(
        &mut self,
        job_idx: usize,
        out_time: f64,
        speed: f64,
        fps: f64,
    ) -> ExportProgressEvent {
        if let Some(&cap) = self.job_durations.get(job_idx) {
            let clamped = out_time.clamp(0.0, cap);
            self.job_out_times[job_idx] = self.job_out_times[job_idx].max(clamped);
            self.job_speeds[job_idx] = speed.max(0.0);
            self.job_fps[job_idx] = fps.max(0.0);
        }
        self.snapshot()
    }

    pub fn complete(&mut self, job_idx: usize) -> ExportProgressEvent {
        if let Some(&cap) = self.job_durations.get(job_idx) {
            self.job_out_times[job_idx] = cap;
            self.job_speeds[job_idx] = 0.0;
            self.job_fps[job_idx] = 0.0;
        }
        self.snapshot()
    }

    pub fn snapshot(&self) -> ExportProgressEvent {
        let produced = self
            .job_out_times
            .iter()
            .sum::<f64>()
            .min(self.total_duration);
        let fraction = if self.total_duration > 0.0 {
            (produced / self.total_duration) * RENDER_SHARE
        } else {
            0.0
        };
        let speed: f64 = self.job_speeds.iter().sum();
        let fps: f64 = self.job_fps.iter().sum();
        let remaining = (self.total_duration - produced).max(0.0);
        ExportProgressEvent {
            fraction,
            out_time: produced,
            total_duration: self.total_duration,
            speed,
            fps,
            eta_secs: if speed > 0.01 {
                Some(remaining / speed)
            } else {
                None
            },
        }
    }
}

/// Removes the scratch directory a chunked export renders into, however the
/// export ends.
struct WorkDir(std::path::PathBuf);

impl Drop for WorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// One rendered piece (chunk or segment) of the timeline.
pub struct SegmentJob {
    pub args: Vec<String>,
    /// Output length, used to weight this job's share of the progress bar.
    pub duration: f64,
}

/// Outcome of a single ffmpeg invocation.
struct JobOutcome {
    ok: bool,
    stderr_tail: Vec<String>,
    exit_code: Option<i32>,
}

/// Run one ffmpeg process to completion, reporting its `-progress` output
/// through `on_progress` as a number of seconds produced so far.
async fn run_job(
    app: &AppHandle,
    state: &ExportState,
    job_id: usize,
    args: Vec<String>,
    mut on_progress: impl FnMut(f64, f64, f64),
) -> Result<JobOutcome> {
    let (mut rx, child) = command(app, FFMPEG)?
        .args(args)
        .spawn()
        .map_err(|e| anyhow!("could not start ffmpeg: {e}"))?;

    if !state.register_child(job_id, child) {
        return Ok(JobOutcome {
            ok: false,
            stderr_tail: Vec::new(),
            exit_code: None,
        });
    }

    let mut parser = ProgressParser::new();
    let mut stderr_tail: Vec<String> = Vec::new();
    let mut finished_cleanly = false;
    let mut exit_code: Option<i32> = None;

    while let Some(event) = rx.recv().await {
        match event {
            CommandEvent::Stdout(bytes) => {
                let line = String::from_utf8_lossy(&bytes).to_string();
                for raw in line.lines() {
                    if let Some(snapshot) = parser.push_line(raw) {
                        if snapshot.done {
                            finished_cleanly = true;
                        }
                        on_progress(snapshot.out_time, snapshot.speed, snapshot.fps);
                    }
                }
            }
            CommandEvent::Stderr(bytes) => {
                let text = String::from_utf8_lossy(&bytes).to_string();
                for raw in text.lines() {
                    if !raw.trim().is_empty() {
                        stderr_tail.push(raw.to_string());
                        if stderr_tail.len() > 40 {
                            stderr_tail.remove(0);
                        }
                    }
                }
            }
            CommandEvent::Terminated(payload) => {
                exit_code = payload.code;
            }
            _ => {}
        }
    }

    state.unregister_child(job_id);

    Ok(JobOutcome {
        ok: finished_cleanly && exit_code.unwrap_or(0) == 0,
        stderr_tail,
        exit_code,
    })
}

/// Render the timeline as chunk jobs (up to `concurrency` in parallel), then
/// stitch them with the concat demuxer.
///
/// See [`super::segmented`] for why the export is chunked instead of one graph.
#[allow(clippy::too_many_arguments)]
pub async fn run_segmented_export(
    app: &AppHandle,
    state: &ExportState,
    jobs: Vec<SegmentJob>,
    concat: Vec<String>,
    total_duration: f64,
    output_path: String,
    workdir: std::path::PathBuf,
    concurrency: usize,
) -> Result<()> {
    state.try_begin()?;
    let _cleanup = WorkDir(workdir);

    let durations: Vec<f64> = jobs.iter().map(|j| j.duration).collect();
    let tracker = Arc::new(Mutex::new(ProgressTracker::new(durations, total_duration)));
    let failure: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let sem = Arc::new(Semaphore::new(concurrency.max(1)));

    let mut handles = Vec::with_capacity(jobs.len());
    for (idx, job) in jobs.into_iter().enumerate() {
        let sem = Arc::clone(&sem);
        let app = app.clone();
        let state = state.clone();
        let tracker = Arc::clone(&tracker);
        let failure = Arc::clone(&failure);

        handles.push(tauri::async_runtime::spawn(async move {
            let _permit = match sem.acquire_owned().await {
                Ok(p) => p,
                Err(_) => return,
            };
            if state.is_stopped() {
                return;
            }

            let outcome = run_job(&app, &state, idx, job.args, |out_time, speed, fps| {
                if !state.is_stopped() {
                    let event = tracker.lock().update(idx, out_time, speed, fps);
                    let _ = app.emit("export:progress", event);
                }
            })
            .await;

            match outcome {
                Ok(_) if state.is_stopped() => {}
                Ok(out) if out.ok => {
                    let event = tracker.lock().complete(idx);
                    let _ = app.emit("export:progress", event);
                }
                Ok(out) => {
                    let msg = if out.stderr_tail.is_empty() {
                        format!("ffmpeg exited with code {:?}", out.exit_code)
                    } else {
                        tail(&out.stderr_tail.join("\n"), 8)
                    };
                    let mut guard = failure.lock();
                    if guard.is_none() {
                        *guard = Some(msg);
                    }
                    drop(guard);
                    state.abort_all();
                }
                Err(e) => {
                    let mut guard = failure.lock();
                    if guard.is_none() {
                        *guard = Some(e.to_string());
                    }
                    drop(guard);
                    state.abort_all();
                }
            }
        }));
    }

    for h in handles {
        let _ = h.await;
    }

    let mut failure = failure.lock().take();

    // Stitch, unless something already went wrong or the user cancelled.
    if failure.is_none() && !state.is_cancelled() {
        match run_job(app, state, usize::MAX, concat, |out_time, speed, fps| {
            let fraction = if total_duration > 0.0 {
                RENDER_SHARE + (out_time / total_duration) * (1.0 - RENDER_SHARE)
            } else {
                RENDER_SHARE
            };
            let _ = app.emit(
                "export:progress",
                ExportProgressEvent {
                    fraction: fraction.min(1.0),
                    out_time: total_duration,
                    total_duration,
                    speed,
                    fps,
                    eta_secs: None,
                },
            );
        })
        .await
        {
            Ok(outcome) if !state.is_cancelled() && !outcome.ok => {
                failure = Some(if outcome.stderr_tail.is_empty() {
                    format!("ffmpeg exited with code {:?}", outcome.exit_code)
                } else {
                    tail(&outcome.stderr_tail.join("\n"), 8)
                });
            }
            Ok(_) => {}
            Err(e) if !state.is_cancelled() => {
                failure = Some(e.to_string());
            }
            Err(_) => {}
        }
    }

    *state.inner.active.lock() = false;
    let cancelled = state.is_cancelled();

    if cancelled {
        let _ = std::fs::remove_file(&output_path);
        let _ = app.emit(
            "export:done",
            ExportDoneEvent {
                output_path,
                cancelled: true,
            },
        );
        return Ok(());
    }

    match failure {
        None => {
            let _ = app.emit(
                "export:done",
                ExportDoneEvent {
                    output_path,
                    cancelled: false,
                },
            );
            Ok(())
        }
        Some(message) => {
            // Remove the truncated file so a failed export never looks like a
            // successful one in Explorer.
            let _ = std::fs::remove_file(&output_path);
            let _ = app.emit(
                "export:error",
                ExportErrorEvent {
                    message: message.clone(),
                },
            );
            Err(anyhow!(message))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_tracker_aggregates_concurrent_jobs_monotonically() {
        let mut t = ProgressTracker::new(vec![10.0, 10.0, 10.0], 30.0);

        let e1 = t.update(0, 4.0, 1.0, 30.0);
        assert!((e1.out_time - 4.0).abs() < 1e-9);
        assert!((e1.speed - 1.0).abs() < 1e-9);
        assert!((e1.fps - 30.0).abs() < 1e-9);

        // Interleaved update from job 1: combined out_time = 4 + 3 = 7, speed = 2.5x.
        let e2 = t.update(1, 3.0, 1.5, 45.0);
        assert!((e2.out_time - 7.0).abs() < 1e-9);
        assert!((e2.speed - 2.5).abs() < 1e-9);
        assert!((e2.fps - 75.0).abs() < 1e-9);
        assert!(e2.fraction > e1.fraction);
        // Remaining 23s at 2.5x -> 9.2s ETA.
        assert!((e2.eta_secs.unwrap() - 9.2).abs() < 1e-6);

        // Out-of-order lower value for job 0 must never move progress backwards.
        let e3 = t.update(0, 2.0, 1.0, 30.0);
        assert!((e3.out_time - 7.0).abs() < 1e-9);
        assert!(e3.fraction >= e2.fraction);
    }

    #[test]
    fn progress_tracker_clamps_overshoot_and_clears_completed_speed() {
        let mut t = ProgressTracker::new(vec![10.0, 10.0], 20.0);

        // Overshoot past a job's planned duration is clamped.
        let e1 = t.update(0, 12.5, 2.0, 60.0);
        assert!((e1.out_time - 10.0).abs() < 1e-9);

        let e2 = t.update(1, 5.0, 1.5, 45.0);
        assert!((e2.out_time - 15.0).abs() < 1e-9);

        // Completing job 0 drops its speed/fps contribution so ETA reflects only active job 1.
        let e3 = t.complete(0);
        assert!((e3.out_time - 15.0).abs() < 1e-9);
        assert!((e3.speed - 1.5).abs() < 1e-9);
        assert!((e3.fps - 45.0).abs() < 1e-9);

        let e4 = t.complete(1);
        assert!((e4.out_time - 20.0).abs() < 1e-9);
        assert!((e4.fraction - RENDER_SHARE).abs() < 1e-9);
        assert!(e4.eta_secs.is_none());
    }

    #[test]
    fn export_state_rejects_overlapping_runs_and_handles_cancel() {
        let state = ExportState::default();
        assert!(!state.is_running());
        assert!(state.cancel().is_err());

        state.try_begin().unwrap();
        assert!(state.is_running());
        assert!(state.try_begin().is_err());

        state.cancel().unwrap();
        assert!(state.is_cancelled());
        assert!(state.is_stopped());

        *state.inner.active.lock() = false;
        assert!(!state.is_running());
    }
}
