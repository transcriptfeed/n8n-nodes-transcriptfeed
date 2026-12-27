import fs from 'node:fs';
import path from 'node:path';

const srcDir = path.join('nodes', 'TranscriptFeed');
const destDir = path.join('dist', 'nodes', 'TranscriptFeed');
fs.mkdirSync(destDir, { recursive: true });
for (const file of ['transcriptfeed.svg', 'transcriptfeed.dark.svg']) {
  fs.copyFileSync(path.join(srcDir, file), path.join(destDir, file));
}
