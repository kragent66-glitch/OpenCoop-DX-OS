// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

export type CareRequestStatus = 'pending' | 'claimed' | 'done' | 'failed' | 'expired'

export interface CareRequestRow {
  id: string
  htxCode: string
  sessionId: string
  text: string
  /** Public facts of the cooperative the AI may state; built by the web when the request is queued. */
  grounding: Record<string, unknown>
  status: CareRequestStatus
  createdAt: Date
  claimedAt: Date | null
  finishedAt: Date | null
}

export interface ExpiredCareRequest {
  id: string
  htxCode: string
  sessionId: string
}

/** A customer sentence waiting for agent A13; same lifecycle as the assistant requests. */
export interface CareRequestRepository {
  /** The cooperative's `customer_care` switch: `agent_settings.enabled` of the row `agent = 'customer_care'`; off when the row is missing. */
  isCareEnabled(htxCode: string): Promise<boolean>
  /** Queues a request for a session of this cooperative; null when the session is not this cooperative's. */
  enqueue(input: { htxCode: string; sessionId: string; text: string; grounding: Record<string, unknown> }): Promise<string | null>
  /** Oldest pending first, marked `claimed`; `FOR UPDATE SKIP LOCKED`, so two agents never get the same request. */
  claim(htxCode: string, limit: number, now: Date): Promise<CareRequestRow[]>
  /** One request of this cooperative, or null; the text of a finished request is blank. */
  find(id: string, htxCode: string): Promise<CareRequestRow | null>
  /** `claimed` -> `pending` again (the agent could not answer yet, e.g. the local model is busy); false when it was not claimed. */
  requeue(id: string, htxCode: string): Promise<boolean>
  /** `claimed` -> `done`/`failed`, text blanked; false when it was not claimed (expired meanwhile). */
  finish(id: string, htxCode: string, status: 'done' | 'failed'): Promise<boolean>
  /**
   * `pending`/`claimed` requests created before the cutoff become `expired` with the text blanked. Without `htxCode` it sweeps every
   * cooperative: system paths only, never with a cooperative's input.
   */
  expireOlderThan(cutoff: Date, htxCode?: string): Promise<ExpiredCareRequest[]>
  /** The retention: finished requests of this cooperative (done, failed, expired) older than the cut-off are deleted; they still hold the grounding. Returns the count. */
  deleteFinishedBefore(htxCode: string, cutoff: Date): Promise<number>
}
