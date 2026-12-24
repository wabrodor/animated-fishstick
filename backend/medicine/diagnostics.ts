/**
 * Removable medication-pipeline diagnostics.
 * Enable with MEDICATION_PIPELINE_DEBUG=true. Logs intentionally exclude
 * patient identifiers, medicine names, prescription text and clinical payloads.
 */
export function medicationPipelineDebug(stage: string, details: Record<string, string | number | boolean | null | undefined> = {}): void {
  if (process.env.MEDICATION_PIPELINE_DEBUG !== 'true') return;
  const safeDetails = Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined));
  console.info(JSON.stringify({ scope: 'APEXCARE_MEDICATION_PIPELINE', stage, at: new Date().toISOString(), ...safeDetails }));
}
