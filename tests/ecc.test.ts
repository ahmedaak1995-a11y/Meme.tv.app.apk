import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  BLUEPRINT_LIMITS,
  clampString,
  normalizeAuthorizedStreamUrl,
  normalizeOptionalHttpUrl,
  normalizeQuality,
  sanitizeDocId,
} from '../src/lib/firebaseValidation.ts';
import { appApiKeyStore } from '../server/appApiKeyStore.ts';
import {
  classifyQualityTier,
  computeHealthScore,
} from '../server/streamRegistryService.ts';
import { canonicalChannelKey } from '../server/dramaliveService.ts';

const ROOT = process.cwd();

test('Firestore blueprint collections and security rules satisfy Eight Pillars invariants', () => {
  const blueprint = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'firebase-blueprint.json'), 'utf8')
  );
  const rules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');

  assert.match(rules, /rules_version\s*=\s*'2';/);
  assert.match(
    rules,
    /match \/\{document=\*\*\} \{\s*allow read, write: if false;/,
    'Default-deny catch-all rule must exist'
  );
  assert.match(rules, /email_verified == true/, 'Verified email check required');
  assert.match(rules, /request\.time/, 'Server timestamp check required');
  assert.match(
    rules,
    /match \/users\/\{userId\}[\s\S]*allow list: if false;/,
    'Directory listing on /users must be blocked'
  );

  const expectedSubcollections = ['favorites', 'watchHistory', 'playlists'];
  for (const sub of expectedSubcollections) {
    const idParam =
      sub === 'favorites'
        ? 'channelId'
        : sub === 'watchHistory'
          ? 'itemId'
          : 'playlistId';
    assert.ok(
      blueprint.firestore[`/users/{userId}/${sub}/{${idParam}}`],
      `Blueprint must declare /users/{userId}/${sub}`
    );
    assert.match(
      rules,
      new RegExp(
        `match /${sub}/\\{[^}]+\\}[\\s\\S]*resource\\.data\\.ownerId == request\\.auth\\.uid`
      ),
      `Rule for ${sub} must enforce ownerId on allow list`
    );
  }
});

test('Validation helpers block Dirty Dozen ID poisoning and URL injection payloads', () => {
  const poisonedId = 'a/b c:../../' + 'x'.repeat(300);
  const safeId = sanitizeDocId(poisonedId);
  assert.ok(safeId.length <= BLUEPRINT_LIMITS.idMaxLen);
  assert.match(safeId, BLUEPRINT_LIMITS.validIdRegex);

  assert.equal(normalizeAuthorizedStreamUrl('javascript:alert(1)'), null);
  assert.equal(normalizeAuthorizedStreamUrl('data:text/html,xss'), null);
  assert.equal(
    normalizeAuthorizedStreamUrl('ftp://invalid.example/live.m3u8'),
    null
  );
  assert.equal(
    normalizeAuthorizedStreamUrl('https://cdn.example.com/live/master.m3u8'),
    'https://cdn.example.com/live/master.m3u8'
  );

  assert.equal(normalizeOptionalHttpUrl('/api/image?url=abc'), '');
  assert.equal(normalizeOptionalHttpUrl('javascript:alert(1)'), '');
  assert.equal(
    normalizeOptionalHttpUrl('https://cdn.example.com/logo.png'),
    'https://cdn.example.com/logo.png'
  );

  assert.equal(normalizeQuality('4K'), '4k');
  assert.equal(normalizeQuality('FHD'), 'fhd');
  assert.equal(normalizeQuality('invalid_tier'.repeat(20)), 'auto');
  assert.equal(clampString('a'.repeat(500), 160).length, 160);
});

test('App API key store hashes keys with scrypt and avoids storing plaintext', () => {
  const { meta, rawKey } = appApiKeyStore.createKey('ECC Verification Key');
  let customId = '';
  const prevEnv = process.env.MEME_API_KEY;
  try {
    assert.ok(rawKey.startsWith('meme_live_'));
    assert.ok(appApiKeyStore.verifyKey(rawKey), 'Created key should verify');
    assert.equal(appApiKeyStore.verifyKey(`${rawKey}_tampered`), null);

    // Custom key validation & scrypt hashing
    assert.throws(() => appApiKeyStore.createKey('Too Short', 'abc'));
    assert.throws(() => appApiKeyStore.createKey('Has Space', 'bad key value'));
    const customSecret = 'TestCustomKey_987654';
    const custom = appApiKeyStore.createKey('Custom ECC Key', customSecret);
    customId = custom.meta.id;
    assert.equal(custom.rawKey, customSecret);
    assert.ok(appApiKeyStore.verifyKey(customSecret), 'Custom key should verify');
    assert.equal(appApiKeyStore.verifyKey(`${customSecret}!`), null);

    const keysFile = path.join(ROOT, 'data', 'app-api-keys.json');
    if (fs.existsSync(keysFile)) {
      const diskContent = fs.readFileSync(keysFile, 'utf8');
      assert.equal(
        diskContent.includes(rawKey),
        false,
        'Plaintext API key must never exist on disk'
      );
      assert.equal(
        diskContent.includes(customSecret),
        false,
        'Plaintext custom API key must never exist on disk'
      );
    }

    // Env key verification (constant-time SHA-256)
    const envSecret = 'EnvSecretKey_2027_Test';
    process.env.MEME_API_KEY = envSecret;
    assert.equal(appApiKeyStore.isEnvKeyConfigured(), true);
    assert.equal(appApiKeyStore.verifyKey(envSecret)?.id, 'env_primary');
    assert.equal(appApiKeyStore.verifyKey('wrong_env_key_12345'), null);
  } finally {
    if (prevEnv === undefined) delete process.env.MEME_API_KEY;
    else process.env.MEME_API_KEY = prevEnv;
    appApiKeyStore.deleteKey(meta.id);
    if (customId) appApiKeyStore.deleteKey(customId);
  }
});

test('Stream registry prioritizes higher quality tiers over SD when healthy', () => {
  const base = {
    format: 'hls' as const,
    headers: {},
    acceptSSL: true,
    status: 'verified' as const,
    latencyMs: 120,
  };
  const fourK = {
    ...base,
    id: 's4k',
    label: 'Server 4K UHD',
    tag: '4K',
    url: 'https://cdn.example.com/4k/index.m3u8',
    proxiedUrl: 'https://cdn.example.com/4k/index.m3u8',
  };
  const sd = {
    ...base,
    id: 'ssd',
    label: 'Server SD 480p',
    tag: 'SD',
    url: 'https://cdn.example.com/sd/index.m3u8',
    proxiedUrl: 'https://cdn.example.com/sd/index.m3u8',
  };

  assert.equal(classifyQualityTier(fourK), '4k');
  assert.equal(classifyQualityTier(sd), 'sd');
  assert.ok(computeHealthScore(fourK) > computeHealthScore(sd));
});

test('Stream registry ranks verified low-latency ABR FHD stream above slow single-tier stream', () => {
  const fastAbr = {
    id: 's_fast_abr',
    label: 'Server A',
    tag: 'HLS',
    format: 'hls' as const,
    url: 'https://cdn.example.com/a/master.m3u8',
    proxiedUrl: 'https://cdn.example.com/a/master.m3u8',
    headers: {},
    acceptSSL: true,
    status: 'verified' as const,
    latencyMs: 95,
    resolution: '1920x1080',
    bitrateKbps: 5200,
    variantCount: 4,
  };
  const slowSingle = {
    id: 's_slow',
    label: 'Server B',
    tag: 'HLS',
    format: 'hls' as const,
    url: 'https://cdn.example.com/b/index.m3u8',
    proxiedUrl: 'https://cdn.example.com/b/index.m3u8',
    headers: {},
    acceptSSL: true,
    status: 'verified' as const,
    latencyMs: 1600,
    resolution: '1280x720',
    bitrateKbps: 1500,
    variantCount: 1,
  };

  assert.equal(classifyQualityTier(fastAbr), 'fhd');
  assert.equal(classifyQualityTier(slowSingle), 'hd');
  assert.ok(computeHealthScore(fastAbr) > computeHealthScore(slowSingle));
});

test('Canonical channel key matches Arabic, English, digit, and word-number mirror names', () => {
  assert.equal(canonicalChannelKey('Alkass 1 | الكاس 1'), canonicalChannelKey('Alkass One'));
  assert.equal(canonicalChannelKey('Alkass 1 | الكاس 1'), canonicalChannelKey('Alkass SHOOF'));
  assert.equal(canonicalChannelKey('Alkass 2 | الكاس 2'), canonicalChannelKey('Alkass Two'));
  assert.equal(canonicalChannelKey('Alkass 2 | الكاس 2'), canonicalChannelKey('Alkass SHOOF 2'));
  assert.equal(canonicalChannelKey('Bein S. 9'), canonicalChannelKey('beIN Sports 9'));
  assert.equal(canonicalChannelKey('Bein S. En 1'), canonicalChannelKey('beIN Sports English 1'));
  assert.equal(canonicalChannelKey('Bein Max. 1'), 'bein_max_1');
  assert.equal(canonicalChannelKey('Bein Max. 2'), 'bein_max_2');
  assert.notEqual(canonicalChannelKey('Bein Max. 1'), canonicalChannelKey('Bein S. 1'));
  assert.equal(canonicalChannelKey('ON Sport | اون سبورت'), canonicalChannelKey('ON Sports'));
  assert.equal(canonicalChannelKey('ON Sport 2 | اون سبورت 2'), 'onsport_2');
  assert.equal(
    canonicalChannelKey('MBC Shahid Sports 1 | ام بي سي شاهد الرياضية 1'),
    'shahid_sport_1'
  );
});

