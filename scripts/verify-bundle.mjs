/**
 * Builds the app with the bundler that `forge deploy` uses, without logging in or uploading.
 * Catches what a type check cannot: unresolved imports and loader errors.
 */
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { getNodeBundler, NativeUIBundler } from '@forge/bundler';

const logger = { info() {}, debug() {}, trace() {}, warn: console.warn, error: console.error };
// The runtime wrapper is downloaded at deploy time and is not part of this app's code.
const wrapperProvider = {
  getNodeRuntimeWrapper: async () => ({ script: '', version: 'local' }),
  getNodeRuntimeLoader: async () => ({ script: '', version: 'local' }),
};
const configReader = { readConfig: async () => ({ app: {} }) };

async function report(name, directory) {
  const files = (await readdir(directory)).filter((file) => /\.(c?js|html)$/.test(file));
  if (files.length === 0) throw new Error(`${name}: the bundler produced no files.`);
  const sizes = await Promise.all(files.map(async (file) => `${file} ${Math.round((await stat(path.join(directory, file))).size / 1024)} KiB`));
  console.log(`ok   ${name}: ${sizes.join(', ')}\n     ${directory}`);
}

const backend = await getNodeBundler(logger, wrapperProvider, configReader).bundle({
  appDirectory: process.cwd(),
  entryPoints: [{ name: 'index', path: './src/index' }],
});
await report('backend', backend.outputDir);

const { nativeUiBundlesDetails } = await new NativeUIBundler(logger).bundleResources([
  { key: 'main', path: 'src/frontend/index.jsx' },
]);
await report('page', nativeUiBundlesDetails[0].path);
