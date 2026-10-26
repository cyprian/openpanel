import { mkdtemp, readFile, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Elysia } from 'elysia';
import { stubAppDeps } from '../../../test/http-fixtures';
import { packageRegistryRoutes } from './package-registry.routes';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

const TOKEN = 'test-package-registry-token';

let app: Pick<Elysia, 'handle'>;
let registryDir: string;

beforeEach(async () => {
  registryDir = await mkdtemp(path.join(os.tmpdir(), 'openpanel-packages-'));
  const { deps } = stubAppDeps();
  deps.config.packageRegistry = { storageDir: registryDir, token: TOKEN };
  app = new Elysia().use(packageRegistryRoutes(deps));
});

afterEach(async () => {
  await rm(registryDir, { recursive: true, force: true });
});

function request(input: { method: string; url: string; headers?: Record<string, string>; body?: Buffer }) {
  return app.handle(new Request(`http://localhost${input.url}`, {
    method: input.method, headers: input.headers, body: input.body,
  }));
}

function upload(filename: string, token = TOKEN) {
  return request({
    method: 'PUT',
    url: `/packages/api/openpanel-ml/${filename}`,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/octet-stream',
    },
    body: Buffer.from('package-bytes'),
  });
}

describe('package registry', () => {
  it('requires a bearer token for uploads', async () => {
    const res = await request({
      method: 'PUT',
      url: '/packages/api/openpanel-ml/openpanel_ml-0.0.1-py3-none-any.whl',
      headers: {
        'content-type': 'application/octet-stream',
      },
      body: Buffer.from('package-bytes'),
    });

    expect(res.status).toBe(401);
  });

  it('uploads a package file and serves it from the simple index', async () => {
    const filename = 'openpanel_ml-0.0.1-py3-none-any.whl';
    const uploadRes = await upload(filename);

    expect(uploadRes.status).toBe(201);
    expect(await uploadRes.json()).toMatchObject({
      package: 'openpanel-ml',
      filename,
      sizeBytes: 13,
      indexUrl: '/packages/simple/openpanel-ml/',
      fileUrl: `/packages/files/openpanel-ml/${filename}`,
    });
    await expect(
      readFile(path.join(registryDir, 'openpanel-ml', filename), 'utf8')
    ).resolves.toBe('package-bytes');

    const indexRes = await request({
      method: 'GET',
      url: '/packages/simple/openpanel-ml/',
    });
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get('content-type')).toContain('text/html');
    expect(await indexRes.text()).toContain(
      `../../files/openpanel-ml/${filename}`
    );

    const downloadRes = await request({
      method: 'GET',
      url: `/packages/files/openpanel-ml/${filename}`,
    });
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get('content-type')).toContain('application/zip');
    expect(await downloadRes.text()).toBe('package-bytes');
  });

  it('normalizes package names for pip-compatible lookups', async () => {
    const filename = 'openpanel_ml-0.0.1.tar.gz';
    await upload(filename);

    const res = await request({
      method: 'GET',
      url: '/packages/simple/OpenPanel_ML/',
    });

    expect(res.status).toBe(200);
    expect(await res.text()).toContain(filename);
  });

  it('rejects unsafe distribution filenames', async () => {
    const res = await upload('openpanel_ml-0.0.1.txt');

    expect(res.status).toBe(400);
  });
});

describe('package registry request validation', () => {
  it('rejects invalid upload credentials', async () => {
    expect((await upload('openpanel_ml-0.0.1-py3-none-any.whl', 'wrong-token')).status).toBe(401);
  });

  it('rejects filenames with a traversal prefix before writing a file', async () => {
    expect((await upload('..openpanel_ml-0.0.1.whl')).status).toBe(400);
  });

  it('rejects unsafe package names', async () => {
    const response = await request({ method: 'GET', url: '/packages/simple/%3Cscript%3E/' });
    expect(response.status).toBe(400);
  });

  it('returns 404 for a missing index and distribution file', async () => {
    expect((await request({ method: 'GET', url: '/packages/simple/missing/' })).status).toBe(404);
    expect((await request({ method: 'GET', url: '/packages/files/missing/missing-0.1.whl' })).status).toBe(404);
  });

  it('rejects empty upload bodies', async () => {
    const response = await request({
      method: 'PUT', url: '/packages/api/openpanel-ml/openpanel_ml-0.0.1.whl',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/octet-stream' },
      body: Buffer.alloc(0),
    });
    expect(response.status).toBe(400);
  });
});
