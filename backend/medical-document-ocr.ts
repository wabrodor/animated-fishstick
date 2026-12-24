import { medicationPipelineDebug} from './medicine/diagnostics.js';
import { env } from './config.js';

export type MedicalOcrLine = {
  text: string;
  confidence?: number;
  page: number;
  boundingBox?: number[][];
};

export type MedicalOcrResult = {
  status: 'COMPLETED' | 'FAILED' | 'UNAVAILABLE';
  rawText?: string;
  lines?: MedicalOcrLine[];
  reason?: string;
  warningCode?: 'NO_TEXT_DETECTED';
};

/** Calls the private plain PaddleOCR service; OCR text is returned only to the worker. */
export async function runMedicalDocumentOcr(buffer: Buffer, mimeType: string): Promise<MedicalOcrResult> {
  medicationPipelineDebug('ocr.started', { fileBytes: buffer.length, mimeType });
  if (!env.PRESCRIPTION_OCR_ENABLED || !env.PRESCRIPTION_OCR_BASE_URL) {
    console.info('[Lab OCR] OCR is disabled or not configured.');
    return { status: 'UNAVAILABLE', reason: 'PaddleOCR service is not enabled or configured.' };
  }

  // The source PDF is sent to the configured PaddleOCR server. Keep this server
  // private/under your control because the PDF can contain patient identifiers.
  console.info('[Lab OCR] Step 1: Sending the PDF to the configured OCR server.', { fileBytes: buffer.length });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), env.PRESCRIPTION_OCR_TIMEOUT_MS);
  try {
    const baseUrl = env.PRESCRIPTION_OCR_BASE_URL.replace(/\/+$/, '').replace(/\/ocr$/i, '');
    const response = await fetch(`${baseUrl}/ocr`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.PRESCRIPTION_OCR_API_KEY}`,
      },
      // Preserve the standard OCR file markers; the FastAPI wrapper verifies
      // the actual format from the decoded bytes.
      body: JSON.stringify({ file: buffer.toString('base64'), fileType: mimeType === 'application/pdf' ? 0 : 1, visualize: false }),
    });
    const payload = await response.json().catch(() => null) as {
      errorCode?: number;
      result?: { ocrResults?: Array<{ prunedResult?: { rec_texts?: unknown; rec_scores?: unknown; dt_polys?: unknown } }> };
    } | null;
    if (!response.ok || !payload || (typeof payload.errorCode === 'number' && payload.errorCode !== 0)) {
      console.error('[Lab OCR] Step 2: OCR server returned an error.', { status: response.status, errorCode: payload?.errorCode ?? null });
      return { status: 'FAILED', reason: `PaddleOCR request failed (code ${payload?.errorCode ?? response.status}).` };
    }

    if (!Array.isArray(payload.result?.ocrResults) || payload.result.ocrResults.some((page) => !page?.prunedResult || !Array.isArray(page.prunedResult.rec_texts))) {
      console.error('[Lab OCR] Step 2: OCR server response format was not recognised.');
      return { status: 'FAILED', reason: 'PaddleOCR returned an unexpected response format.' };
    }

    console.info('[Lab OCR] Step 2: OCR server returned text.', { pages: payload.result.ocrResults.length });

    const lines: MedicalOcrLine[] = [];
    let characterCount = 0;
    for (const [pageIndex, page] of payload.result.ocrResults.entries()) {
      const result = page.prunedResult;
      const texts = Array.isArray(result?.rec_texts) ? result.rec_texts : [];
      const scores = Array.isArray(result?.rec_scores) ? result.rec_scores : [];
      const polygons = Array.isArray(result?.dt_polys) ? result.dt_polys : [];
      for (let index = 0; index < texts.length && lines.length < 1000; index += 1) {
        const rawLine = texts[index];
        if (typeof rawLine !== 'string' || !rawLine.trim()) continue;
        const text = rawLine.trim().slice(0, Math.max(0, 20_000 - characterCount));
        if (!text) break;
        characterCount += text.length + 1;
        const score = scores[index];
        const rawBox = polygons[index];
        const boundingBox = Array.isArray(rawBox)
          ? rawBox.filter((point): point is number[] => Array.isArray(point) && point.length >= 2 && point.slice(0, 2).every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate))).map((point) => point.slice(0, 2))
          : undefined;
        lines.push({
          text,
          page: pageIndex + 1,
          ...(typeof score === 'number' && Number.isFinite(score) ? { confidence: Math.max(0, Math.min(1, score)) } : {}),
          ...(boundingBox?.length ? { boundingBox } : {}),
        });
      }
      if (characterCount >= 20_000) break;
    }
    const rawText = lines.map((line) => line.text).join('\n');
    console.info('[Lab OCR] Step 3: OCR text is ready.', { lineCount: lines.length, textCharacters: rawText.length });
    medicationPipelineDebug('ocr.completed', { lineCount: lines.length, textCharacters: rawText.length });
    return { status: 'COMPLETED', rawText, lines, ...(!rawText ? { warningCode: 'NO_TEXT_DETECTED' as const } : {}) };
  } catch (error) {
    const reason = error instanceof Error && error.name === 'AbortError'
      ? `PaddleOCR timed out after ${env.PRESCRIPTION_OCR_TIMEOUT_MS} ms.`
      : 'PaddleOCR service could not be reached.';
    console.error('[Lab OCR] OCR request failed.', { reason });
    return { status: 'FAILED', reason };
  } finally {
    clearTimeout(timeout);
  }
}
