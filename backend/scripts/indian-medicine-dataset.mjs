
import {
  createWriteStream,
  createReadStream,
  promises as fs,
} from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const SOURCE_URL =
  'https://raw.githubusercontent.com/junioralive/Indian-Medicine-Dataset/main/DATA/indian_medicine_data.csv';

const OUTPUT_DIR = path.resolve(
  process.cwd(),
  'data',
  'medicine-catalogue'
);

const OUTPUT_FILE = path.join(
  OUTPUT_DIR,
  'indian_medicine_data.csv'
);

const TEMP_FILE = `${OUTPUT_FILE}.download`;

const MAX_RETRIES = 3;
const MIN_FILE_SIZE = 1024 * 1024; // 1 MB

async function download() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      console.log(`Downloading medicine dataset (${attempt}/${MAX_RETRIES})`);

      const response = await fetch(SOURCE_URL, {
        redirect: 'follow',
        signal: AbortSignal.timeout(120000),
        headers: {
          'User-Agent': 'ApexCare-Medicine-Catalogue/1.0',
        },
      });

      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status}`);
      }

      const hash = crypto.createHash('sha256');
      let bytesDownloaded = 0;

      const meter = new Transform({
        transform(chunk, encoding, callback) {
          bytesDownloaded += chunk.length;
          hash.update(chunk);
          callback(null, chunk);
        },
      });

      await pipeline(
        response.body,
        meter,
        createWriteStream(TEMP_FILE)
      );

      if (bytesDownloaded < MIN_FILE_SIZE) {
        throw new Error('Downloaded file is unexpectedly small.');
      }

      // Validate that the response is the expected CSV.
      const handle = await fs.open(TEMP_FILE, 'r');
      const headerBuffer = Buffer.alloc(2048);
      const { bytesRead } = await handle.read(
        headerBuffer,
        0,
        headerBuffer.length,
        0
      );
      await handle.close();

      const header = headerBuffer
        .subarray(0, bytesRead)
        .toString('utf8')
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)[0];

      const requiredColumns = [
        'id',
        'name',
        'price(₹)',
        'Is_discontinued',
        'manufacturer_name',
        'type',
        'pack_size_label',
        'short_composition1',
        'short_composition2',
      ];

      for (const column of requiredColumns) {
        if (!header.includes(column)) {
          throw new Error(`Invalid CSV: missing column ${column}`);
        }
      }

      await fs.rename(TEMP_FILE, OUTPUT_FILE);

      console.log('\nDownload completed successfully.');
      console.log(`File: ${OUTPUT_FILE}`);
      console.log(`Size: ${(bytesDownloaded / 1024 / 1024).toFixed(2)} MB`);
      console.log(`SHA-256: ${hash.digest('hex')}`);
      console.log('Source: junioralive/Indian-Medicine-Dataset');
      console.log('\nNext step: validate and import into MongoDB.');

      return;
    } catch (error) {
      await fs.rm(TEMP_FILE, { force: true });

      console.error(`Attempt ${attempt} failed: ${error.message}`);

      if (attempt === MAX_RETRIES) {
        throw error;
      }

      await new Promise(resolve => setTimeout(resolve, attempt * 3000));
    }
  }
}

download().catch(error => {
  console.error('\nDataset download failed:', error.message);
  process.exitCode = 1;
});
