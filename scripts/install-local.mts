#!/usr/bin/env node
// Installs a release packed on this machine into THREEBOT_HOME/runtime and switches `current` to
// it, with the installer `threebot update` uses (checksum, npm ci --omit=dev, current/previous
// links). For a copy that publishes no GitHub releases, so `threebot update` has nothing to fetch.
// Run after `node scripts/pack-release.mts --out <dir>`, then restart the service.
//   node scripts/install-local.mts <release dir> [version]
import { readFile } from "node:fs/promises";
import path from "node:path";
import { activate, currentVersion, homeDir, installRelease } from "../server/release.mts";

const [releaseDir, version = currentVersion()] = process.argv.slice(2);
if (!releaseDir) {
  console.error("Usage: node scripts/install-local.mts <release dir> [version]");
  process.exit(1);
}
const home = homeDir();
// The installer downloads its two files; here they are read from disk instead.
const fromDisk = async (file: string) => {
  const bytes = await readFile(file);
  return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
};
const dir = await installRelease(
  { version, archive: path.join(releaseDir, `threebot-${version}.tar.gz`), sums: path.join(releaseDir, "SHA256SUMS") },
  { home, fetchImpl: fromDisk as never, log: (line: string) => console.log(line) },
);
const before = await activate(dir, home);
console.log(`current -> ${dir} (was ${before})`);
