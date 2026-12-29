// Mobile browsers can open the export in a separate tab without window.opener.
// Use only the same-origin channel for this randomly identified job.
export function openExportChannel(jobId) {
  if (!jobId || !globalThis.BroadcastChannel) return null;
  try {
    return new BroadcastChannel(`collabmd-export:${jobId}`);
  } catch {
    return null;
  }
}
