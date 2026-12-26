#!/usr/bin/env node
// Signs a release artifact with the Ed25519 release key.
// Usage: node scripts/sign-update.mjs <artifact> [key.pem]
// Writes <artifact>.sig containing the Base64 signature.

import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const [artifact, keyArg] = process.argv.slice(2);
if (!artifact) {
  console.error('Usage: node scripts/sign-update.mjs <artifact> [key.pem]');
  process.exit(1);
}

const keyPath = keyArg || process.env.YAME_RELEASE_KEY || path.join(homedir(), '.config', 'yame', 'release-signing.pem');
const privateKey = createPrivateKey(readFileSync(keyPath));
const signature = sign(null, readFileSync(artifact), privateKey);
writeFileSync(`${artifact}.sig`, `${signature.toString('base64')}\n`);
console.log(`${artifact}.sig`);
