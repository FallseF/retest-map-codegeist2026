import { checkManifest } from './manifest-checks.mjs';

const result = await checkManifest();
const checks = [
  ['Forge CLI validators (what lint and deploy run)', result.cli],
  ['@forge/manifest JSON schema, without app.rovo', result.schema],
  ['app.rovo against its documented limits', result.rovo],
];
for (const [name, problems] of checks) {
  console.log(`${problems.length === 0 ? 'ok  ' : 'FAIL'} ${name}: ${problems.length} errors`);
  for (const problem of problems) console.log(`     ${problem}`);
}
for (const message of result.schemaUnmodified) console.log(`note Published schema on the unmodified file: ${message}`);
process.exit(checks.some(([, problems]) => problems.length > 0) ? 1 : 0);
