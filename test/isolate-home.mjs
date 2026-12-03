// Point the plugin data directory at a throwaway daemon home so tests never touch real host data.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const paseoHome = mkdtempSync(join(tmpdir(), 'utracode-home-'));
process.env.PASEO_HOME = paseoHome;
process.on('exit', () => rmSync(paseoHome, { recursive: true, force: true }));
