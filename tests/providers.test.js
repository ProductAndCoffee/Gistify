const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config/providers.js');

test('normalizeTopics deduplicates, cleans, and guarantees "other"', () => {
  assert.deepEqual(
    config.normalizeTopics('AI, Engineering, ai, My Topic!!'),
    ['ai', 'engineering', 'my-topic', 'other']
  );
  assert.deepEqual(config.normalizeTopics(''), config.DEFAULT_TOPICS);
});

test('manifest.json is valid Manifest V3 for Firefox Desktop and Android 131+', () => {
  const manifestPath = path.join(__dirname, '..', 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.action);
  assert.equal(manifest.browser_action, undefined);
  assert.ok(manifest.permissions.includes('scripting'));
  assert.ok(!manifest.permissions.includes('downloads'));

  assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, '131.0');
  assert.equal(manifest.browser_specific_settings.gecko_android.strict_min_version, '131.0');

  // Every configured provider origin + GitHub API must be declared in host_permissions
  for (const provider of Object.values(config.PROVIDERS)) {
    assert.ok(
      manifest.host_permissions.includes(provider.origin),
      `Missing host_permission for ${provider.origin}`
    );
  }
  assert.ok(manifest.host_permissions.includes(config.GITHUB_ORIGIN));
});
