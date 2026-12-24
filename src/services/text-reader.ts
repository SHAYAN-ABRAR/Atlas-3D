export interface PrintedLine {
  text: string;
  /** Middle of the line, in image pixels. */
  px: number;
  py: number;
}

/**
 * Reads the text printed on a map, on this device. Tesseract's engine and its
 * English data come from a CDN on first use; the browser keeps them.
 */
export async function readPrintedText(canvas: HTMLCanvasElement): Promise<PrintedLine[]> {
  const { createWorker, OEM, PSM } = await import('tesseract.js');
  let fail = () => {};
  const failed = new Promise<never>((_, reject) => {
    fail = () =>
      reject(new Error('Its labels were not read, because the text reader did not download.'));
  });
  // A download that fails halfway is only reported to the error handler.
  const worker = await Promise.race([
    createWorker('eng', OEM.LSTM_ONLY, {
      // Served with the app. A worker script that is out of reach raises an error no page can catch.
      workerPath: new URL('tesseract.js/dist/worker.min.js', import.meta.url).href,
      workerBlobURL: false,
      errorHandler: () => fail(),
    }).catch(() => failed),
    failed,
  ]);
  try {
    // Map labels are scattered words, not paragraphs. A picture has no print
    // resolution, and without one the engine writes its guess to the console.
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, user_defined_dpi: '200' });
    const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
    return (data.blocks ?? []).flatMap((block) =>
      block.paragraphs.flatMap((paragraph) =>
        paragraph.lines.map(({ text, bbox }) => ({
          text: text.trim(),
          px: (bbox.x0 + bbox.x1) / 2,
          py: (bbox.y0 + bbox.y1) / 2,
        })),
      ),
    );
  } finally {
    await worker.terminate();
  }
}
