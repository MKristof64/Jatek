import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareAppVersions,
  fetchLatestAppRelease,
  parseLatestAppRelease,
  releaseApkName,
} from '../src/lib/appRelease.js';

const validDigest = `sha256:${'a'.repeat(64)}`;

test('release lookup times out, rejects HTTP errors and allows a clean retry', async () => {
  await assert.rejects(fetchLatestAppRelease('1.1.2', {
    timeout: 10,
    fetchImpl: (_, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    }),
  }), { name: 'AbortError' });
  await assert.rejects(fetchLatestAppRelease('1.1.2', {
    fetchImpl: async () => new Response(null, { status: 503 }),
  }), /503/);
  const release = await fetchLatestAppRelease('1.1.2', {
    fetchImpl: async (_, options) => {
      assert.equal(options.redirect, 'error');
      return Response.json(releasePayload());
    },
  });
  assert.equal(release.version, '1.2.0');
});

function releasePayload(overrides = {}) {
  return {
    tag_name: 'v1.2.0',
    draft: false,
    prerelease: false,
    html_url: 'https://github.com/MKristof64/Jatek/releases/tag/v1.2.0',
    assets: [
      {
        name: releaseApkName,
        size: 4_000_000,
        digest: validDigest,
        browser_download_url:
          'https://github.com/MKristof64/Jatek/releases/download/v1.2.0/Az-ivos-jatek.apk',
      },
    ],
    ...overrides,
  };
}

test('semantic app versions compare numerically', () => {
  assert.equal(compareAppVersions('1.1.2', '1.1.1'), 1);
  assert.equal(compareAppVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareAppVersions('v2.0.0', '2.0.0'), 0);
  assert.equal(compareAppVersions('1.0.9', '1.1.0'), -1);
  assert.throws(() => compareAppVersions('latest', '1.0.0'));
});

test('latest release parser returns only a newer verified GitHub APK', () => {
  assert.deepEqual(parseLatestAppRelease(releasePayload(), '1.1.2'), {
    version: '1.2.0',
    url: 'https://github.com/MKristof64/Jatek/releases/download/v1.2.0/Az-ivos-jatek.apk',
    sha256: 'a'.repeat(64),
    size: 4_000_000,
    releaseUrl: 'https://github.com/MKristof64/Jatek/releases/tag/v1.2.0',
  });
  assert.equal(parseLatestAppRelease(releasePayload(), '1.2.0'), null);
  assert.equal(parseLatestAppRelease(releasePayload({ draft: true }), '1.1.2'), null);
});

test('latest release parser rejects an unverified or foreign APK', () => {
  const mismatched = releasePayload();
  mismatched.assets[0].browser_download_url =
    'https://github.com/MKristof64/Jatek/releases/download/v1.1.9/Az-ivos-jatek.apk';
  assert.throws(() => parseLatestAppRelease(mismatched, '1.1.2'));
  assert.throws(() => parseLatestAppRelease(releasePayload({ tag_name: 'v1.3.0' }), '1.1.2'));
  assert.throws(() =>
    parseLatestAppRelease(
      releasePayload({
        assets: [
          {
            name: releaseApkName,
            digest: validDigest,
            browser_download_url: 'https://example.com/Az-ivos-jatek.apk',
          },
        ],
      }),
      '1.1.2',
    ),
  );

  assert.throws(() =>
    parseLatestAppRelease(
      releasePayload({
        assets: [
          {
            name: releaseApkName,
            digest: null,
            browser_download_url:
              'https://github.com/MKristof64/Jatek/releases/download/v1.2.0/Az-ivos-jatek.apk',
          },
        ],
      }),
      '1.1.2',
    ),
  );

  assert.throws(() =>
    parseLatestAppRelease(
      releasePayload({ html_url: 'https://example.com/releases/tag/v1.2.0' }),
      '1.1.2',
    ),
  );

  assert.throws(() =>
    parseLatestAppRelease(
      releasePayload({
        html_url: 'https://github.com/MKristof64/Jatek/releases/tag/v1.2.0?unsafe=1',
      }),
      '1.1.2',
    ),
  );
});

test('APK download addresses reject extra credentials, ports, query and fragments', () => {
  for (const url of [
    'https://user:secret@github.com/MKristof64/Jatek/releases/download/v1.2.0/Az-ivos-jatek.apk',
    'https://github.com:444/MKristof64/Jatek/releases/download/v1.2.0/Az-ivos-jatek.apk',
    'https://github.com/MKristof64/Jatek/releases/download/v1.2.0/Az-ivos-jatek.apk?token=secret',
    'https://github.com/MKristof64/Jatek/releases/download/v1.2.0/Az-ivos-jatek.apk#other',
  ]) {
    const payload = releasePayload();
    payload.assets[0].browser_download_url = url;
    assert.throws(() => parseLatestAppRelease(payload, '1.1.2'));
  }
});
