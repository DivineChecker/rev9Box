/**
 * Keep every test run away from the deployment's real data dir.
 *
 * Imported first by each test file: node --test gives every file its own
 * process, so DATA_DIR points at a throwaway folder — the stored session,
 * library and download jobs on a live host are never read or cleared.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'rev9box-test-data-'));
