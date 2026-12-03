// One-time migration into DSH's own provider and secret stores. This does not
// install a second model adapter or change native tool/session ownership.
import { randomUUID } from 'node:crypto';
const importedName=baseUrl=>{const hostname=new URL(baseUrl).hostname;return hostname==='api.deepseek.com'?'DeepSeek 官方（ATB 导入）':'ATB · '+hostname;};
export async function clarifyImportedProvider(ctx){
  const view=ctx.settingsController.describe().namespaces.find(item=>item.ns==='llm-pi-ai'),profile=view?.value?.providers?.['atb-imported'];
  if(profile?.displayName==='ATB 已有模型'&&profile.baseURL)await ctx.settingsController.update('llm-pi-ai',{providers:{'atb-imported':{...profile,displayName:importedName(profile.baseURL)}}},view.revision);
}
export async function importAtbModel(ctx, { sessionId, baseUrl, apiKey, model, selectedModels = [], protocol = 'chat' }) {
  const resolved = await ctx.sessionController.resolveAgent(sessionId);
  if ('error' in resolved) throw resolved.error;
  const view = ctx.settingsController.describe().namespaces.find(item => item.ns === 'llm-pi-ai');
  if (!view) throw Error('Native model settings are unavailable');
  const modelState = resolved.agent.model, selection = modelState.current();
  // A fresh DSH session has a built-in DeepSeek fallback even without an
  // account. Only a recorded/user-configured or actually available native
  // choice should prevent migration of the user's working ATB configuration.
  if ((modelState.recordedSelection ? modelState.recordedSelection() : selection) || Object.keys(view.value?.providers || {}).length) return { imported: false, reason: 'native-configured' };
  if (selection) {
    try { if ((await ctx.llm.listModels(selection.provider)).some(item => item.id === selection.model)) return { imported: false, reason: 'native-configured' }; } catch {}
  }
  if (![baseUrl, apiKey, model].every(value => typeof value === 'string' && value.trim()) || !['chat', 'responses'].includes(protocol)) return { imported: false, reason: 'incomplete' };
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('Invalid model base URL');
  const provider = 'atb-imported', ref = 'ATB_IMPORTED_MODEL_API_KEY';
  const models = [...new Set([model, ...selectedModels].filter(value => typeof value === 'string' && value.trim()))].slice(0, 100);
  await ctx.credentialsController.set(ref, apiKey);
  await ctx.settingsController.update('llm-pi-ai', { providers: { [provider]: {
    displayName: importedName(baseUrl), api: protocol === 'responses' ? 'openai-responses' : 'openai-completions',
    apiKeyEnv: ref, baseURL: baseUrl,
    models: models.map(id => ({ id, name: id, contextWindow: 65536, maxTokens: 8192 })),
    retryPolicy: { mode: 'normal', maxRetries: 0 },
  } } }, view.revision);
  await ctx.sessionController.selectModel({ sessionId, provider, model });
  return { imported: true };
}

// Explicit module-form saves use their own provider. They never replace a
// provider installed by DSH or overwrite the one-time imported credentials.
export async function configureAtbModel(ctx, { sessionId, provider, ref, baseUrl, apiKey, model, selectedModels = [], protocol = 'chat' }) {
  if (!/^atb-profile-[a-f0-9]{16}$/.test(provider) || !/^ATB_PROFILE_[A-F0-9]{16}$/.test(ref)) throw Error('Invalid ATB provider');
  if (![baseUrl, apiKey, model].every(value => typeof value === 'string' && value.trim()) || !['chat', 'responses'].includes(protocol)) throw Error('Complete model configuration is required');
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('Invalid model base URL');
  const view = ctx.settingsController.describe().namespaces.find(item => item.ns === 'llm-pi-ai');
  if (!view) throw Error('Native model settings are unavailable');
  const models = [...new Set([model, ...selectedModels].filter(value => typeof value === 'string' && value.trim()))].slice(0, 100);
  // Stage a fresh secret: a stale settings revision must not mutate the key
  // referenced by the currently active provider.
  const staged=ref+'_'+randomUUID().replaceAll('-','').toUpperCase();
  await ctx.credentialsController.set(staged, apiKey);
  try{await ctx.settingsController.update('llm-pi-ai', { providers: { ...view.value?.providers, [provider]: {
    displayName: 'ATB · ' + url.hostname, api: protocol === 'responses' ? 'openai-responses' : 'openai-completions',
    apiKeyEnv: staged, baseURL: baseUrl, models: models.map(id => ({ id, name: id, contextWindow: 65536, maxTokens: 8192 })),
    retryPolicy: { mode: 'normal', maxRetries: 0 },
  } } }, view.revision);}catch(error){await ctx.credentialsController.unset(staged).catch(()=>{});throw error;}
  const previous=view.value?.providers?.[provider]?.apiKeyEnv;
  if(typeof previous==='string'&&(previous===ref||previous.startsWith(ref+'_'))&&!Object.entries(view.value?.providers||{}).some(([id,item])=>id!==provider&&item.apiKeyEnv===previous))await ctx.credentialsController.unset(previous).catch(()=>{});
  await ctx.sessionController.selectModel({ sessionId, provider, model });
  return { configured: true };
}
