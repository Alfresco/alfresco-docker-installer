import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Every ACS version offered by the acsVersion prompt must have a template
// folder with the two files the generator copies. A missing folder only shows
// up at generation time as "Error copying Docker files".
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INDEX = fs.readFileSync(path.join(ROOT, 'generators', 'app', 'index.js'), 'utf8');
const TEMPLATES = path.join(ROOT, 'generators', 'app', 'templates');

function offeredVersions() {
  const prompt = INDEX.match(/name: 'acsVersion'[\s\S]*?choices: \[([^\]]*)\][\s\S]*?default: '([^']+)'/);
  assert.ok(prompt, 'acsVersion prompt not found in index.js');
  const versions = [...prompt[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
  return { versions, defaultVersion: prompt[2] };
}

describe('version templates', () => {
  const { versions, defaultVersion } = offeredVersions();

  test('the default version is one of the offered versions', () => {
    assert.ok(versions.includes(defaultVersion), `default ${defaultVersion} is not offered`);
  });

  for (const version of versions) {
    test(`ACS ${version} has a template folder`, () => {
      for (const file of ['.env', 'docker-compose.yml']) {
        assert.ok(
          fs.existsSync(path.join(TEMPLATES, version, file)),
          `templates/${version}/${file} is missing`
        );
      }
    });
  }
});
