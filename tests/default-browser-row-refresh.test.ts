import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { refreshedStatus } from '../src/features/settings/defaultBrowserStatus';

// "Make default" opens Windows' Default apps; the person chooses Acira there and comes back. The row used to read the status once, when it opened, and went on
// asking them to choose Acira until Settings was closed and opened again (the first-run setup has a "Check again" button for this; Settings had none).
const notDefault = { supported: true, isDefault: false, statusKnown: true, note: 'Choose Acira in Windows Settings' };

test('after the person made Acira the default, the row says so on the next answer', () => {
  const requested = { ...notDefault, requested: true };
  const now = refreshedStatus(requested, { ...notDefault, isDefault: true, note: 'Acira is your default browser' });
  assert.equal(now?.isDefault, true);
  assert.equal(now?.requested, undefined, 'a request that is over is not kept');
});

test('while it is still not the default, "requested" is kept (a plain status answer never carries it)', () => {
  const requested = { ...notDefault, requested: true };
  assert.deepEqual(refreshedStatus(requested, notDefault), { ...notDefault, requested: true });
  assert.deepEqual(refreshedStatus(undefined, notDefault), notDefault, 'nothing was requested: the answer as it is');
  assert.deepEqual(refreshedStatus(notDefault, { ...notDefault, note: 'x' }), { ...notDefault, note: 'x' });
});

test('an answer that did not arrive leaves the row as it was', () => {
  assert.equal(refreshedStatus(notDefault, undefined), notDefault);
  assert.equal(refreshedStatus(undefined, undefined), undefined);
});

test('the row asks again when the window gets focus, and stops when it goes away', () => {
  const source = fs.readFileSync(new URL('../src/features/settings/DefaultBrowserRow.tsx', import.meta.url), 'utf8');
  assert.match(source, /window\.addEventListener\('focus', ask\)/);
  assert.match(source, /window\.removeEventListener\('focus', ask\)/);
  assert.match(source, /refreshedStatus\(previous, result\.defaults \|\| result\.defaultResult\)/);
});

// The words under "Default browser", in the order of what is known. The 14.5 video showed Windows holding Acira for HTTP and HTTPS while the row still offered
// "Make default": the row must never tell the person to finish a step Windows already has, and never claim one it cannot see.
import { defaultBrowserDetailKind } from '../src/features/settings/defaultBrowserStatus';

test('the row words: default beats everything, an error never hides a default, "requested" needs a status that is known', () => {
  const base = { supported: true, isDefault: false, statusKnown: true, note: 'n' };
  assert.equal(defaultBrowserDetailKind({ status: { ...base, isDefault: true, requested: true }, error: 'Windows did not change the default browser.', mac: false }), 'isDefault');
  assert.equal(defaultBrowserDetailKind({ status: { ...base, isDefault: true }, error: '', mac: false }), 'isDefault');
  assert.equal(defaultBrowserDetailKind({ status: base, error: 'Windows did not change the default browser.', mac: false }), 'error');
  assert.equal(defaultBrowserDetailKind({ status: { ...base, requested: true }, error: '', mac: false }), 'requested');
  assert.equal(defaultBrowserDetailKind({ status: { ...base, requested: true }, error: '', mac: true }), 'requestedMac');
  assert.equal(defaultBrowserDetailKind({ status: { ...base, requested: true, statusKnown: false }, error: '', mac: false }), 'note', 'Windows gave no answer: say so, do not say "finish"');
  assert.equal(defaultBrowserDetailKind({ status: base, error: '', mac: false }), 'note');
  assert.equal(defaultBrowserDetailKind({ status: { ...base, note: '' }, error: '', mac: false }), 'notDefault');
});

test('the row and the setup step both use it', () => {
  const row = fs.readFileSync(new URL('../src/features/settings/DefaultBrowserRow.tsx', import.meta.url), 'utf8');
  assert.match(row, /defaultBrowserDetailKind\(\{ status, error, mac: isMac\(\) \}\)/);
  const step = fs.readFileSync(new URL('../src/features/onboarding/steps.tsx', import.meta.url), 'utf8');
  assert.match(step, /defaults\?\.requested && defaults\.statusKnown !== false/);
});
