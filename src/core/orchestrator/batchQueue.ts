import { features } from "@/core/config/features";
import type { BatchAnalysisJob } from "@/core/schema/types";

export interface BatchQueueOrchestrator {
  createJob(job: Omit<BatchAnalysisJob, "status" | "progress">): BatchAnalysisJob;
  startJob(jobId: string): Promise<void>;
  pauseJob(jobId: string): void;
  resumeJob(jobId: string): void;
  retryFailedTabs(jobId: string): Promise<void>;
  getJob(jobId: string): BatchAnalysisJob | undefined;
}

export class StubBatchQueue implements BatchQueueOrchestrator {
  private readonly jobs = new Map<string, BatchAnalysisJob>();

  createJob(job: Omit<BatchAnalysisJob, "status" | "progress">): BatchAnalysisJob {
    const created: BatchAnalysisJob = {
      ...job,
      status: "queued",
      progress: {
        total: job.tabs.length,
        done: 0,
        failed: 0
      }
    };
    this.jobs.set(job.jobId, created);
    return created;
  }

  async startJob(_jobId: string): Promise<void> {
    if (!features.enableBatchAnalysis) {
      throw new Error("Batch analysis is disabled in MVP (features.enableBatchAnalysis = false)");
    }
  }

  pauseJob(_jobId: string): void {
    if (!features.enableBatchAnalysis) {
      throw new Error("Batch analysis is disabled in MVP (features.enableBatchAnalysis = false)");
    }
  }

  resumeJob(_jobId: string): void {
    if (!features.enableBatchAnalysis) {
      throw new Error("Batch analysis is disabled in MVP (features.enableBatchAnalysis = false)");
    }
  }

  async retryFailedTabs(_jobId: string): Promise<void> {
    if (!features.enableBatchAnalysis) {
      throw new Error("Batch analysis is disabled in MVP (features.enableBatchAnalysis = false)");
    }
  }

  getJob(jobId: string): BatchAnalysisJob | undefined {
    return this.jobs.get(jobId);
  }
}
