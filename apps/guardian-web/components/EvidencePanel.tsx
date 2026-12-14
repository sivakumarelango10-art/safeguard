"use client";

import { useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  EVIDENCE_RETENTION_DAYS,
  MAX_EVIDENCE_BYTES,
  SIGNED_EVIDENCE_TTL_SECONDS,
} from "../lib/config";
import {
  buildEvidenceStoragePath,
  computeBlobSha256Hex,
  formatDurationSeconds,
  formatFileSize,
  pickSupportedRecorderMimeType,
  type EvidenceRetentionDays,
} from "../lib/evidence";
import { isAuthSessionError } from "../lib/sos";
import type { EmergencySession, EvidenceFile, RetentionHealth } from "../lib/types";

interface EvidencePanelProps {
  supabase: SupabaseClient;
  userId: string;
  activeSession: EmergencySession | null;
  evidenceFiles: EvidenceFile[];
  retentionHealth: RetentionHealth | null;
  onRefresh: () => Promise<void>;
  onAuthExpired: () => void;
  onStatusMessage: (msg: string) => void;
  onErrorMessage: (err: string) => void;
  onRecordingStateChange?: (recording: boolean) => void;
}

export function EvidencePanel({
  supabase,
  userId,
  activeSession,
  evidenceFiles,
  retentionHealth,
  onRefresh,
  onAuthExpired,
  onStatusMessage,
  onErrorMessage,
  onRecordingStateChange,
}: EvidencePanelProps) {
  const [mediaType, setMediaType] = useState<"audio" | "video">("audio");
  const [retentionDays, setRetentionDays] = useState<EvidenceRetentionDays>(30);
  const [consentChecked, setConsentChecked] = useState(false);
  const [recording, setRecording] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [holdTargetId, setHoldTargetId] = useState<string | null>(null);
  const [holdReasonInput, setHoldReasonInput] = useState("Incident review in progress");
  const [pendingRetry, setPendingRetry] = useState<{
    blob: Blob;
    mediaType: "audio" | "video";
    durationSeconds: number;
    sessionId: string;
    mimeType: string;
    retentionDays: EvidenceRetentionDays;
  } | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startMsRef = useRef<number>(0);

  const browserSupportsCapture =
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== "undefined";

  function stopTracksAndTimer() {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }

  useEffect(() => {
    onRecordingStateChange?.(recording);
  }, [onRecordingStateChange, recording]);

  useEffect(() => {
    return () => {
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.onstop = null;
        recorderRef.current.stop();
      }
      stopTracksAndTimer();
      onRecordingStateChange?.(false);
    };
  }, [onRecordingStateChange]);

  async function uploadRecordedBlob(params: {
    blob: Blob;
    mediaType: "audio" | "video";
    durationSeconds: number;
    sessionId: string;
    mimeType: string;
    retentionDays: EvidenceRetentionDays;
  }) {
    setUploading(true);
    onErrorMessage("");
    onStatusMessage("");

    try {
      if (params.blob.size > MAX_EVIDENCE_BYTES) {
        onErrorMessage(`Recording exceeds the ${formatFileSize(MAX_EVIDENCE_BYTES)} storage limit per clip.`);
        return;
      }

      await supabase
        .from("emergency_sessions")
        .update({ recording_status: "uploading" })
        .eq("id", params.sessionId)
        .eq("owner_id", userId);

      const sha256 = await computeBlobSha256Hex(params.blob);
      const storagePath = buildEvidenceStoragePath(userId, params.sessionId, params.mimeType);

      const { error: uploadError } = await supabase.storage
        .from("emergency-evidence")
        .upload(storagePath, params.blob, {
          contentType: params.mimeType || (params.mediaType === "video" ? "video/webm" : "audio/webm"),
          upsert: false,
        });

      if (uploadError) {
        if (isAuthSessionError(uploadError)) {
          onAuthExpired();
        } else {
          setPendingRetry(params);
          await supabase
            .from("emergency_sessions")
            .update({ recording_status: "failed" })
            .eq("id", params.sessionId)
            .eq("owner_id", userId);
          onErrorMessage(`Evidence upload failed (${uploadError.message}). You can retry upload below.`);
        }
        return;
      }

      const { error: metaError } = await supabase.from("evidence_files").insert({
        session_id: params.sessionId,
        owner_id: userId,
        media_type: params.mediaType,
        storage_path: storagePath,
        duration_seconds: params.durationSeconds,
        sha256,
        mime_type: params.mimeType || null,
        file_size_bytes: params.blob.size,
        consent_confirmed_at: new Date().toISOString(),
        retention_days: params.retentionDays,
      });

      if (metaError) {
        await supabase.storage.from("emergency-evidence").remove([storagePath]);
        setPendingRetry(params);
        onErrorMessage(`Metadata save failed (${metaError.message}); rolled back storage object. You can retry upload.`);
        return;
      }

      await supabase
        .from("emergency_sessions")
        .update({ recording_status: "uploaded" })
        .eq("id", params.sessionId)
        .eq("owner_id", userId);

      setPendingRetry(null);
      onStatusMessage(
        `Evidence uploaded securely to private storage (SHA-256: ${sha256.slice(0, 12)}..., retention ${params.retentionDays}d).`,
      );
      await onRefresh();
    } finally {
      setUploading(false);
    }
  }

  async function startRecording() {
    if (!activeSession || !browserSupportsCapture || recording || uploading) return;
    if (!consentChecked) {
      onErrorMessage("Confirm the visible recording & lawful-consent acknowledgment before recording.");
      return;
    }

    onErrorMessage("");
    onStatusMessage("");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: mediaType === "video",
      });
      streamRef.current = stream;

      const selectedMime = pickSupportedRecorderMimeType(mediaType) ?? "";
      const recorder = selectedMime
        ? new MediaRecorder(stream, { mimeType: selectedMime })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      startMsRef.current = Date.now();
      setElapsedSeconds(0);

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const durationSeconds = Math.max(1, Math.round((Date.now() - startMsRef.current) / 1000));
        const finalMime = recorder.mimeType || selectedMime || (mediaType === "video" ? "video/webm" : "audio/webm");
        const blob = new Blob(chunksRef.current, { type: finalMime });
        stopTracksAndTimer();
        setRecording(false);
        recorderRef.current = null;

        if (blob.size === 0) {
          onErrorMessage("Recording captured 0 bytes and was discarded.");
          return;
        }
        void uploadRecordedBlob({
          blob,
          mediaType,
          durationSeconds,
          sessionId: activeSession.id,
          mimeType: finalMime,
          retentionDays,
        });
      };

      await supabase
        .from("emergency_sessions")
        .update({ recording_status: "recording" })
        .eq("id", activeSession.id)
        .eq("owner_id", userId)
        .eq("status", "active");

      recorder.start(1000);
      recorderRef.current = recorder;
      setRecording(true);
      timerRef.current = window.setInterval(() => {
        setElapsedSeconds(Math.floor((Date.now() - startMsRef.current) / 1000));
      }, 1000);
    } catch (err) {
      stopTracksAndTimer();
      setRecording(false);
      const message = err instanceof Error ? err.message : "Microphone/camera permission denied or unavailable.";
      onErrorMessage(`Could not start visible recording: ${message}`);
    }
  }

  function stopRecording() {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    }
  }

  async function openSignedEvidence(file: EvidenceFile) {
    setBusyId(file.id);
    onErrorMessage("");
    const { data, error } = await supabase.storage
      .from("emergency-evidence")
      .createSignedUrl(file.storage_path, SIGNED_EVIDENCE_TTL_SECONDS);

    if (error || !data?.signedUrl) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error?.message ?? "Could not generate signed URL.");
    } else {
      window.open(data.signedUrl, "_blank", "noopener,noreferrer");
    }
    setBusyId(null);
  }

  async function updateRetention(file: EvidenceFile, nextDays: EvidenceRetentionDays) {
    setBusyId(file.id);
    onErrorMessage("");
    const { error } = await supabase
      .from("evidence_files")
      .update({ retention_days: nextDays })
      .eq("id", file.id)
      .eq("owner_id", userId);

    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
    } else {
      onStatusMessage(`Evidence retention updated to ${nextDays} days.`);
      await onRefresh();
    }
    setBusyId(null);
  }

  function requestRetentionHold(file: EvidenceFile) {
    if (file.retention_hold) {
      void updateRetentionHold(file, false, null);
      return;
    }
    setConfirmDeleteId(null);
    setHoldTargetId(file.id);
    setHoldReasonInput("Incident review in progress");
  }

  async function updateRetentionHold(file: EvidenceFile, enableHold: boolean, rawReason: string | null) {
    const cleanReason = enableHold ? (rawReason ?? "").trim() : null;
    if (enableHold && !cleanReason) {
      onErrorMessage("A non-empty reason is required when placing a retention hold.");
      return;
    }

    setBusyId(file.id);
    onErrorMessage("");
    const { error } = await supabase
      .from("evidence_files")
      .update({
        retention_hold: enableHold,
        retention_hold_reason: cleanReason,
      })
      .eq("id", file.id)
      .eq("owner_id", userId);

    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
    } else {
      setHoldTargetId(null);
      onStatusMessage(
        enableHold
          ? "Retention hold placed. Automated purge will skip this file."
          : "Retention hold cleared. Standard retention schedule applies.",
      );
      await onRefresh();
    }
    setBusyId(null);
  }

  async function deleteEvidence(file: EvidenceFile) {
    setBusyId(file.id);
    onErrorMessage("");
    onStatusMessage("");

    const { error: storageError } = await supabase.storage
      .from("emergency-evidence")
      .remove([file.storage_path]);

    if (storageError) {
      if (isAuthSessionError(storageError)) onAuthExpired();
      else onErrorMessage(`Could not remove storage file: ${storageError.message}`);
      setBusyId(null);
      return;
    }

    const { error: rowError } = await supabase
      .from("evidence_files")
      .delete()
      .eq("id", file.id)
      .eq("owner_id", userId);

    if (rowError) {
      if (isAuthSessionError(rowError)) onAuthExpired();
      else onErrorMessage(`Storage file removed, but metadata delete failed: ${rowError.message}`);
    } else {
      setConfirmDeleteId(null);
      onStatusMessage("Evidence file permanently deleted.");
      await onRefresh();
    }
    setBusyId(null);
  }

  return (
    <section className="panel stack" aria-labelledby="evidence-heading">
      <div className="row between">
        <div>
          <div className="eyebrow">Consent-based capture</div>
          <h2 id="evidence-heading" style={{ margin: "6px 0 0" }}>
            Audio &amp; video evidence
          </h2>
        </div>
        {recording && (
          <span className="pill red" role="status">
            <span className="dot red" />
            RECORDING LIVE · {formatDurationSeconds(elapsedSeconds)}
          </span>
        )}
      </div>

      <div className="notice">
        Visible, user-initiated recording only. No silent or covert background capture. Recording stops if you close or suspend this browser tab; continuous mobile capture requires the native iOS app.
      </div>

      {retentionHealth && (
        <div className="subpanel row between" style={{ fontSize: 12 }}>
          <span className="muted">
            Automated retention: <strong>{retentionHealth.held_count}</strong> held ·{" "}
            <strong>{retentionHealth.due_count}</strong> due ·{" "}
            <strong>{retentionHealth.failed_count}</strong> failed
          </span>
          {retentionHealth.last_run && (
            <span className="muted">
              Last scheduler run ({retentionHealth.last_run.status}):{" "}
              {new Date(retentionHealth.last_run.started_at).toLocaleString()}
            </span>
          )}
        </div>
      )}

      {!activeSession ? (
        <div className="subpanel muted" style={{ fontSize: 13 }}>
          Start an active emergency SOS session first to record new evidence. You can still view, adjust retention, or permanently delete existing files below.
        </div>
      ) : !browserSupportsCapture ? (
        <div className="subpanel error">
          This browser does not expose MediaRecorder / getUserMedia APIs. Use a supported browser or native device client.
        </div>
      ) : (
        <div className="subpanel stack">
          <div className="row">
            <div style={{ flex: "1 1 180px", minWidth: 0 }}>
              <label className="label" htmlFor="evidence-mode">Capture type</label>
              <select
                id="evidence-mode"
                className="field"
                disabled={recording || uploading}
                value={mediaType}
                onChange={(e) => setMediaType(e.target.value as "audio" | "video")}
              >
                <option value="audio">Audio only (microphone)</option>
                <option value="video">Video + Audio (camera &amp; mic)</option>
              </select>
            </div>
            <div style={{ flex: "1 1 180px", minWidth: 0 }}>
              <label className="label" htmlFor="evidence-retention">Retention window</label>
              <select
                id="evidence-retention"
                className="field"
                disabled={recording || uploading}
                value={retentionDays}
                onChange={(e) => setRetentionDays(Number(e.target.value) as EvidenceRetentionDays)}
              >
                {EVIDENCE_RETENTION_DAYS.map((days) => (
                  <option key={days} value={days}>
                    {days} days
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="row" style={{ alignItems: "flex-start", fontSize: 12, color: "#c4c8d0" }}>
            <input
              type="checkbox"
              disabled={recording || uploading}
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
            />
            <span>
              I understand browser OS permissions will be prompted visibly, and I will comply with applicable laws and informed-consent requirements before recording any person.
            </span>
          </label>

          <div className="row">
            {!recording ? (
              <button
                type="button"
                className="button danger sm"
                disabled={uploading || !consentChecked}
                onClick={() => void startRecording()}
              >
                {uploading ? "Hashing & uploading..." : `Start visible ${mediaType} recording`}
              </button>
            ) : (
              <button
                type="button"
                className="button sm"
                onClick={stopRecording}
              >
                Stop &amp; upload encrypted SHA-256 evidence
              </button>
            )}
          </div>
        </div>
      )}

      {pendingRetry && (
        <div className="danger-box row between">
          <span>A local recording has not finished uploading ({formatFileSize(pendingRetry.blob.size)}).</span>
          <div className="row">
            <button
              type="button"
              className="button sm"
              disabled={uploading}
              onClick={() => void uploadRecordedBlob(pendingRetry)}
            >
              Retry upload
            </button>
            <button
              type="button"
              className="button secondary sm"
              disabled={uploading}
              onClick={() => setPendingRetry(null)}
            >
              Discard
            </button>
          </div>
        </div>
      )}

      <div className="stack-sm">
        <strong style={{ fontSize: 13 }}>Stored private evidence ({evidenceFiles.length})</strong>
        {evidenceFiles.length === 0 ? (
          <p className="muted" style={{ fontSize: 13, margin: 0 }}>
            No evidence recordings stored.
          </p>
        ) : (
          evidenceFiles.map((file) => (
            <div className="contact" key={file.id}>
              <div style={{ minWidth: 0, flex: "1 1 220px" }}>
                <div className="row">
                  <strong>{file.media_type.toUpperCase()}</strong>
                  <span className="pill" style={{ padding: "2px 8px", fontSize: 11 }}>
                    {formatDurationSeconds(file.duration_seconds)} · {formatFileSize(file.file_size_bytes)}
                  </span>
                  {file.retention_hold && (
                    <span className="pill amber" style={{ padding: "2px 8px", fontSize: 11 }}>
                      Hold: {file.retention_hold_reason ?? "Active"}
                    </span>
                  )}
                  {file.deletion_status === "failed" && (
                    <span className="pill red" style={{ padding: "2px 8px", fontSize: 11 }}>
                      Purge failed ({file.deletion_attempts}/5)
                    </span>
                  )}
                </div>
                <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
                  Recorded {new Date(file.created_at).toLocaleString()} · Expires {new Date(file.retention_until).toLocaleDateString()}
                </div>
                {file.last_deletion_error && (
                  <div className="error" style={{ fontSize: 11, marginTop: 2 }}>
                    Last purge error: {file.last_deletion_error}
                  </div>
                )}
                {file.sha256 && (
                  <div className="mono muted" style={{ fontSize: 11, marginTop: 2 }}>
                    SHA-256: {file.sha256.slice(0, 24)}...
                  </div>
                )}
              </div>
              <div className="row">
                <select
                  aria-label="Retention days"
                  className="field"
                  style={{ width: "auto", padding: "6px 8px", fontSize: 12 }}
                  disabled={busyId === file.id}
                  value={file.retention_days}
                  onChange={(e) => void updateRetention(file, Number(e.target.value) as EvidenceRetentionDays)}
                >
                  {EVIDENCE_RETENTION_DAYS.map((days) => (
                    <option key={days} value={days}>
                      {days}d
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="button secondary sm"
                  disabled={busyId === file.id}
                  onClick={() => void openSignedEvidence(file)}
                >
                  View ({SIGNED_EVIDENCE_TTL_SECONDS}s URL)
                </button>
                <button
                  type="button"
                  className="button secondary sm"
                  disabled={busyId === file.id}
                  onClick={() => requestRetentionHold(file)}
                >
                  {file.retention_hold ? "Release hold" : "Hold"}
                </button>
                <button
                  type="button"
                  className="button danger sm"
                  disabled={busyId === file.id}
                  onClick={() => {
                    setHoldTargetId(null);
                    setConfirmDeleteId(confirmDeleteId === file.id ? null : file.id);
                  }}
                >
                  Delete
                </button>
              </div>
              {holdTargetId === file.id && (
                <div className="confirm-drawer stack-sm" style={{ flexBasis: "100%" }}>
                  <label className="label" htmlFor={`hold-reason-${file.id}`}>
                    Retention hold reason (pauses automatic purge)
                  </label>
                  <input
                    id={`hold-reason-${file.id}`}
                    className="field"
                    value={holdReasonInput}
                    maxLength={120}
                    onChange={(e) => setHoldReasonInput(e.target.value)}
                    placeholder="Incident review in progress"
                  />
                  <div className="row">
                    <button
                      type="button"
                      className="button sm"
                      disabled={busyId === file.id || !holdReasonInput.trim()}
                      onClick={() => void updateRetentionHold(file, true, holdReasonInput)}
                    >
                      {busyId === file.id ? "Saving..." : "Confirm hold"}
                    </button>
                    <button
                      type="button"
                      className="button secondary sm"
                      disabled={busyId === file.id}
                      onClick={() => setHoldTargetId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              {confirmDeleteId === file.id && (
                <div className="confirm-drawer stack-sm" style={{ flexBasis: "100%" }}>
                  <p className="error" style={{ margin: 0, fontSize: 12 }}>
                    Permanently delete this evidence recording and its encrypted storage file? This cannot be undone.
                  </p>
                  <div className="row">
                    <button
                      type="button"
                      className="button danger sm"
                      disabled={busyId === file.id}
                      onClick={() => void deleteEvidence(file)}
                    >
                      {busyId === file.id ? "Deleting..." : "Confirm delete"}
                    </button>
                    <button
                      type="button"
                      className="button secondary sm"
                      disabled={busyId === file.id}
                      onClick={() => setConfirmDeleteId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
