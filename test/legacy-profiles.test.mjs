import './isolate-home.mjs';

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

import { scanLegacyProfiles } from '../shared/legacy-profiles.ts';
import { agentProfiles, worker, workerSystemPrompt, withToolRestrictions, workflowMaker } from '../shared/profiles.ts';

const customAgent = {
  id: 'data-analyst', name: 'Data Analyst', notes: 'Phân tích dữ liệu.', mode: 'default',
  disallowedTools: ['Write'], systemPrompt: '# Analyst\n\nChỉ đọc dữ liệu.',
};
const definitions = [...Object.values(agentProfiles), worker, customAgent];

// Cách plugin từng sinh prompt cho profile trên host.
const installed = (definition) => ({
  id: definition.id,
  name: definition.name,
  provider: 'claude',
  systemPrompt: withToolRestrictions(
    definition.id === workflowMaker.id ? definition.systemPrompt : workerSystemPrompt(definition),
    definition.disallowedTools,
  ),
});

test('scanLegacyProfiles selects only profiles installed by the plugin', () => {
  const profiles = [
    ...Object.values(agentProfiles).map(installed),
    installed(customAgent),
    { id: 'worker', systemPrompt: workerSystemPrompt(worker) },
    { id: 'utracode-lead', systemPrompt: `Prompt cũ.\n\n${workerSystemPrompt(worker)}` },
    { id: 'my-own', systemPrompt: 'Prompt riêng.' },
  ];
  const { removable, kept } = scanLegacyProfiles(profiles, definitions);
  assert.deepEqual(kept, []);
  assert.deepEqual(removable, profiles.filter(({ id }) => id !== 'my-own').map(({ id }) => id));
});

test('scanLegacyProfiles keeps same-ID profiles whose prompt is not plugin generated', () => {
  const profiles = [
    { id: 'explorer', systemPrompt: 'Prompt do người dùng tự viết.' },
    { id: 'verifier' },
    { id: 'workflow-maker', systemPrompt: '# WorkFlow Maker\n\nĐã sửa hoàn toàn.' },
    { id: 'utracode-worker', systemPrompt: 'Không liên quan.' },
    { id: 'planner', systemPrompt: installed(agentProfiles.planner).systemPrompt },
    { id: 'unrelated', systemPrompt: workerSystemPrompt(worker) },
  ];
  const { removable, kept } = scanLegacyProfiles(profiles, definitions);
  assert.deepEqual(removable, ['planner']);
  assert.deepEqual(kept.map(({ id }) => id), ['explorer', 'verifier', 'workflow-maker', 'utracode-worker']);
  assert.ok(kept.every(({ reason }) => /system prompt/.test(reason)));
});

test('scanLegacyProfiles still matches a profile installed before the definition prompt changed', () => {
  const older = { ...agentProfiles.explorer, systemPrompt: '# Khảo sát cũ\n\nMô tả cũ.\n\nPhần còn lại.' };
  const profile = installed(older);
  // Heading and first paragraph differ, but the plugin handoff text is still present.
  assert.deepEqual(scanLegacyProfiles([profile], definitions).removable, ['explorer']);
  // WorkFlow Maker has no handoff, so only its opening identifies it.
  const maker = { id: 'workflow-maker', systemPrompt: `${workflowMaker.systemPrompt.split('\n\n').slice(0, 2).join('\n\n')}\n\nBản cũ.` };
  assert.deepEqual(scanLegacyProfiles([maker], definitions).removable, ['workflow-maker']);
});

async function loadClient() {
  // The client bundle resolves extensionless imports. Match that behavior for the Node test.
  const clientModule = new URL('../client/legacy-profiles.ts', import.meta.url).href;
  const resolver = registerHooks({
    resolve(specifier, context, nextResolve) {
      return nextResolve(
        context.parentURL === clientModule && specifier === '../shared/legacy-profiles' ? specifier + '.ts' : specifier,
        context,
      );
    },
  });
  try {
    return await import(clientModule);
  } finally {
    resolver.deregister();
  }
}

test('removeLegacyProfiles patches the host config without touching other profiles', async () => {
  const { detectLegacyProfiles, removeLegacyProfiles } = await loadClient();
  const mine = { id: 'my-own', name: 'Mine', provider: 'codex', systemPrompt: 'Riêng.' };
  const edited = { id: 'explorer', name: 'Explorer', provider: 'codex', systemPrompt: 'Đã sửa.' };
  let agentProfilesConfig = [installed(agentProfiles.explorer), mine, installed(agentProfiles.verifier), edited];
  agentProfilesConfig = [installed(agentProfiles.explorer), mine, installed(agentProfiles.verifier)];
  const patches = [];
  const config = {
    get: async () => ({ config: { agentProfiles: agentProfilesConfig } }),
    async patch(patch) {
      patches.push(patch);
      agentProfilesConfig = patch.agentProfiles;
    },
  };

  assert.deepEqual((await detectLegacyProfiles(config, definitions)).removable, ['explorer', 'verifier']);
  assert.equal(await removeLegacyProfiles(config, definitions), 2);
  assert.deepEqual(agentProfilesConfig, [mine]);
  assert.equal(patches.length, 1);
  // Nothing left to remove: no further write.
  assert.equal(await removeLegacyProfiles(config, definitions), 0);
  assert.equal(patches.length, 1);

  // A profile whose prompt was edited is kept and reported.
  agentProfilesConfig = [edited, mine];
  assert.equal(await removeLegacyProfiles(config, definitions), 0);
  assert.deepEqual(agentProfilesConfig, [edited, mine]);
  assert.deepEqual((await detectLegacyProfiles(config, definitions)).kept.map(({ id }) => id), ['explorer']);
});
