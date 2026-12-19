import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yame-cli-e2e-'));
const cargoBin = path.join(os.homedir(), '.cargo', 'bin');
const env = {
  ...process.env,
  YAME_HOME: path.join(tmp, 'home'),
  PATH: `${cargoBin}${path.delimiter}${process.env.PATH ?? ''}`,
};
const bin = path.join(root, 'src-tauri', 'target', 'debug', 'yame-cli');
const secretValue = 'test-token-value';

function run(args, { json = true, expectFailure = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, json ? ['--json', ...args] : args, { cwd: root, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (expectFailure) {
        assert.notEqual(code, 0, `${args.join(' ')} should fail`);
        resolve({ code, stdout, stderr });
        return;
      }
      if (code !== 0) {
        reject(new Error(`${args.join(' ')} failed:\n${stderr || stdout}`));
        return;
      }
      resolve({ code, stdout, stderr });
    });
  });
}

async function json(args) {
  return JSON.parse((await run(args)).stdout);
}

async function main() {
  let server;
  try {
    const built = spawnSync(
      'cargo',
      ['build', '--manifest-path', 'src-tauri/Cargo.toml', '--bin', 'yame-cli'],
      { cwd: root, env, stdio: 'inherit' },
    );
    assert.equal(built.status, 0, 'cargo build failed');

    server = http.createServer((req, res) => {
      if (req.url === '/hello') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    const seeded = await json(['ws', 'list']);
    assert.ok(seeded.some((workspace) => workspace.name === 'Playground'));

    const created = await json(['ws', 'create', 'Sandbox']);
    assert.equal(created.name, 'Sandbox');
    const workspace = ['--workspace', 'Sandbox'];

    assert.equal((await json([...workspace, 'col', 'create', 'Demo'])).type, 'collection');
    assert.equal(
      (await json([...workspace, 'folder', 'create', 'Demo/Inner'])).type,
      'folder',
    );
    const requestNode = await json([
      ...workspace,
      'req',
      'create',
      'Demo/Inner/Ping',
      '--method',
      'GET',
      '--url',
      `http://127.0.0.1:${port}/hello`,
    ]);
    assert.equal(requestNode.method, 'GET');
    assert.equal(requestNode.url, `http://127.0.0.1:${port}/hello`);

    const patch = {
      headers: [{ key: 'X-Test', value: '1', enabled: true }],
    };
    await json([
      ...workspace,
      'req',
      'update',
      'Demo/Inner/Ping',
      '--patch',
      JSON.stringify(patch),
    ]);
    const updated = await json([...workspace, 'show', 'Demo/Inner/Ping']);
    assert.equal(updated.headers[0].key, 'X-Test');

    await json([...workspace, 'env', 'set', 'Default', `token=${secretValue}`, '--secret']);
    const masked = await json([...workspace, 'env', 'show', 'Default']);
    assert.equal(masked.variables.find((item) => item.key === 'token').value, '********');
    const revealed = await json([...workspace, 'env', 'show', 'Default', '--show-secrets']);
    assert.equal(revealed.variables.find((item) => item.key === 'token').value, secretValue);

    const response = await json([...workspace, 'run', 'Demo/Inner/Ping']);
    assert.equal(response.status, 200);
    assert.match(response.bodyText, /"ok":true/);

    const history = await json([...workspace, 'history', '--limit', '1']);
    assert.equal(history[0].status, 200);

    await run([...workspace, 'mv', 'Demo/Inner/Ping', 'Demo'], { json: false });
    const listed = await json([...workspace, 'ls', 'Demo']);
    assert.ok(listed.some((node) => node.path === 'Demo/Ping'));

    await run([...workspace, 'rm', 'Demo/Ping'], { json: false });
    await run([...workspace, 'show', 'Demo/Ping'], { expectFailure: true });

    console.log('\nCLI e2e passed: workspace, tree, request, env, run, history, move, remove.');
  } finally {
    server?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});