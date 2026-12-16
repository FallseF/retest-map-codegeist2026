import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const SKIPPED = new Set(['node_modules', '.git', 'dist']);

const walk = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (SKIPPED.has(entry.name)) return [];
    const path = join(folder, entry.name);
    return entry.isDirectory() ? walk(path) : entry.isFile() ? [path] : [];
  });

/** The files of the repository, relative to `root`. Also works in a ZIP download, which has no Git data. */
export function listRepoFiles(root = '.'): string[] {
  if (existsSync(join(root, '.git'))) {
    try {
      return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
        cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      }).split('\n').filter((file) => file && existsSync(join(root, file)));
    } catch {
      // Git is not installed or cannot read the repository.
    }
  }
  return walk(root).map((file) => relative(root, file));
}
