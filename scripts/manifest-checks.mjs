import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse, stringify } from 'yaml';

const { ProcessorBuilder, ValidationTypes, validate } = createRequire(import.meta.url)('@forge/manifest');

/** Limits from https://developer.atlassian.com/platform/forge/manifest-reference/#rovo-metadata */
function checkRovoMetadata(rovo) {
  if (!rovo) return ['app.rovo is missing. Deploys of apps with rovo:skill or rovo:mcp need it from 2027-01-05.'];
  const problems = [];
  const keywords = rovo.keywords ?? [];
  if (!rovo.tag || rovo.tag.length > 8) problems.push('app.rovo.tag must have 1 to 8 characters.');
  if (!rovo.description || rovo.description.length > 100) problems.push('app.rovo.description must have 1 to 100 characters.');
  if (keywords.length === 0 || keywords.join('').length > 50) problems.push('app.rovo.keywords must have 1 to 50 characters in total.');
  const extra = Object.keys(rovo).filter((key) => !['tag', 'description', 'keywords'].includes(key));
  if (extra.length > 0) problems.push(`app.rovo has undocumented keys: ${extra.join(', ')}.`);
  return problems;
}

const messages = (result) => (result.errors ?? []).map((error) => `${error.level}: ${error.message}`);

/**
 * Three checks, because no single one covers `app.rovo`:
 * - `cli`: the validators `forge lint` and `forge deploy` run. They skip the JSON schema.
 * - `schema`: the published JSON schema, with `app.rovo` taken out. @forge/manifest 13.11.0
 *   does not know that property yet and rejects it, although the CLI accepts it.
 * - `rovo`: the documented limits for `app.rovo`.
 */
export async function checkManifest() {
  const cli = await ProcessorBuilder.instance()
    .withValidation(ValidationTypes.FULL)
    .withoutSchemaValidation()
    .withOptions({ deprecatedRuntimes: [] })
    .build()
    .process();

  const manifest = parse(await readFile('manifest.yml', 'utf8'));
  const { rovo, ...app } = manifest.app;
  const directory = await mkdtemp(path.join(tmpdir(), 'retest-map-manifest-'));
  try {
    const file = path.join(directory, 'manifest.yml');
    await writeFile(file, stringify({ ...manifest, app }));
    // The validator resolves handlers, resources and skills next to the manifest it reads.
    for (const name of ['src', 'skills']) await symlink(path.resolve(name), path.join(directory, name));
    const schema = await validate(false, file);
    const unmodified = await validate(false);
    return {
      manifest,
      cli: messages(cli),
      schema: messages(schema),
      schemaUnmodified: messages(unmodified),
      rovo: checkRovoMetadata(rovo),
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
