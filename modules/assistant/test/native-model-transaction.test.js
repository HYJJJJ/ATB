import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createNativeHost } from '../server/native/host.js';
import { configureAtbModel } from '../server/native/model-import.js';

const deferred = () => {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
};

test('clearing conversation cannot replace a session selected while its model is copied', { timeout: 5000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'atb-native-clear-transaction-'));
  const copying = deferred(), release = deferred(), sessions = [];
  const runtime = new EventEmitter();
  runtime.origin = 'https://127.0.0.1:1'; runtime.url = runtime.origin;
  runtime.start = async () => {}; runtime.close = async () => {};
  runtime.control = async (method, params = {}) => {
    if (method === 'list') return { items: sessions.map(sessionId => ({ sessionId })) };
    if (method === 'create') {
      const sessionId = 'session-' + (sessions.length + 1);
      sessions.push(sessionId); return { sessionId };
    }
    if (method === 'state') return { running: false };
    if (method === 'model-status') return { modelReady: true, modelSelection: { provider: 'fixture', model: 'fixture' } };
    if (method === 'model') {
      assert.equal(params.sessionId, 'session-3', 'only the new blank session receives the copied model');
      copying.resolve(); await release.promise; return {};
    }
    throw Error('Unexpected native control: ' + method);
  };
  const host = createNativeHost({ directory, getSettings: () => ({}), registry: async () => ({ definitions: [] }), runtimeFactory: () => runtime });
  let clearing;
  try {
    await host.info('synthetic-owner');
    const other = await host.createSession('synthetic-owner');
    clearing = host.clearConversation('synthetic-owner');
    const outcome = clearing.then(value => ({ value }), error => ({ error }));
    await copying.promise;
    await host.select('synthetic-owner', other.sessionId);
    release.resolve();
    const result = await outcome;
    assert.equal((await host.info('synthetic-owner')).sessionId, 'session-2', 'late clear must preserve the newer user selection');
    assert.equal(result.error?.status, 409, 'the stale clear reports a conflict');
  } finally {
    release.resolve(); await clearing?.catch(() => {}); await host.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('a model settings conflict preserves the active provider credential and profile', async () => {
  const provider = 'atb-profile-0123456789abcdef', ref = 'ATB_PROFILE_0123456789ABCDEF';
  const original = { api: 'openai-completions', apiKeyEnv: ref, baseURL: 'https://fixture.invalid/v1', models: [{ id: 'old', name: 'old', contextWindow: 65536, maxTokens: 8192 }] };
  const profiles = { [provider]: structuredClone(original) }, credentials = new Map([[ref, 'synthetic-old']]);
  let selected = { sessionId: 'fixture-session', provider, model: 'old' };
  const ctx = {
    credentialsController: {
      set: async (key, value) => { credentials.set(key, value); },
      unset: async key => { credentials.delete(key); },
    },
    settingsController: {
      describe: () => ({ namespaces: [{ ns: 'llm-pi-ai', revision: 7, value: { providers: structuredClone(profiles) } }] }),
      update: async (namespace, _patch, revision) => {
        assert.equal(namespace, 'llm-pi-ai'); assert.equal(revision, 7);
        throw Error('settings/conflict');
      },
    },
    sessionController: { selectModel: async value => { selected = value; } },
  };
  await assert.rejects(configureAtbModel(ctx, { sessionId: 'fixture-session', provider, ref, baseUrl: 'https://fixture.invalid/v1', apiKey: 'synthetic-new', model: 'new' }), /settings\/conflict/);
  assert.equal(credentials.get(ref), 'synthetic-old', 'failed save must not overwrite the active secret');
  assert.deepEqual(profiles[provider], original, 'failed save leaves the active provider unchanged');
  assert.deepEqual(selected, { sessionId: 'fixture-session', provider, model: 'old' });
  assert.equal(credentials.size, 1, 'failed save removes any staged credential');
});
