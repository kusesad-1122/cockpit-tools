import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidElement, type ReactElement } from 'react';
import { loadHookModule, settlePromises } from '../../../../tests/helpers/reactHookHarness';
import { useCodexPelicanStore } from '../../../stores/useCodexPelicanStore';
import { CODEX_PELICAN_DEFAULT_PROMPT } from '../../../types/codexPelican';
import { DEGRADED_PROBE_EFFORT, DEGRADED_PROBE_MODEL, DEGRADED_PROBE_PROMPT, PELICAN_BENCHMARKS } from './pelicanBenchmarks';
import { gradePelicanDegradationProbe } from './pelicanScoring';

function elements(node: unknown): ReactElement<Record<string, any>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, any>>(node)) return [];
  return [node, ...elements(node.props.children)];
}

test('a pinned custom question survives presets and fresh drafts until explicitly replaced or unpinned', async (t) => {
  const store = useCodexPelicanStore;
  const freshDraft = () => store.setState(store.getInitialState(), true);
  t.after(freshDraft);
  let saved = '';
  let failSave = false;
  const translate = (key: string) => key;
  const error = { clear() {}, set: (message: string) => { errors.push(message); } };
  const errors: string[] = [];
  const h = loadHookModule(new URL('./PelicanSetup.tsx', import.meta.url), {
    'react-i18next': { useTranslation: () => ({ t: translate }) },
    '../../../stores/useCodexPelicanStore': {
      useCodexPelicanStore: (select: (state: ReturnType<typeof store.getState>) => unknown) => select(store.getState()),
    },
    '../../../stores/useCodexAccountStore': { useCodexAccountStore: () => [] },
    '../../../services/codexWakeupService': { getCodexWakeupState: async () => ({ model_presets: [] }) },
    '../../../hooks/useDurableUiSetting': { useDurableUiSetting: () => saved },
    '../../../utils/durableUiSettings': {
      CODEX_PELICAN_PINNED_PROMPT_KEY: 'pinned-prompt',
      async saveDurableUiSetting(key: string, value: string) {
        assert.equal(key, 'pinned-prompt');
        if (failSave) throw new Error('write failed');
        saved = value;
      },
    },
    '../../ModalErrorMessage': { useModalErrorState: () => error, ModalErrorMessage: () => null },
    '../../SingleSelectDropdown': { SingleSelectDropdown: () => null },
    './PelicanProviderSetup': { PelicanProviderSetup: () => null },
  });
  t.after(h.unmount);
  h.render(() => h.exports.PelicanSetup({ mask: (value: string) => value }));
  const find = (match: (node: ReactElement<Record<string, any>>) => boolean) => {
    const node = elements(h.flush()).find(match);
    assert.ok(node);
    return node.props;
  };
  const prompt = () => find(node => node.type === 'textarea');
  const select = (id: string) => find(node => node.props.ariaLabel === 'pelican.benchmark').onChange(id);
  const edit = (value: string) => prompt().onChange({ target: { value } });
  const button = (key: string) => find(node => node.type === 'button' && node.props.children === key);
  const click = async (key: string) => {
    const action = button(key);
    assert.equal(action.type, 'button');
    assert.equal(action.disabled, false);
    action.onClick();
    await settlePromises();
  };

  assert.equal(prompt().value, CODEX_PELICAN_DEFAULT_PROMPT);
  select('custom');
  edit('  ');
  assert.equal(button('pelican.pinPrompt').disabled, true);
  const question = '  Explain this example.\n请给出两种解法。  ';
  edit(question);
  assert.equal(saved, '');
  await click('pelican.pinPrompt');
  assert.equal(saved, question);
  select('candy');
  assert.equal(prompt().value, PELICAN_BENCHMARKS.candy);
  select('custom');
  assert.equal(prompt().value, question);

  edit('A second question');
  assert.equal(saved, question);
  failSave = true;
  await click('pelican.replacePinnedPrompt');
  assert.equal(saved, question);
  assert.equal(prompt().value, 'A second question');
  assert.deepEqual(errors, ['pelican.savePromptFailed']);
  failSave = false;
  await click('pelican.replacePinnedPrompt');
  freshDraft();
  assert.equal(prompt().value, 'A second question');
  await click('pelican.unpinPrompt');
  assert.equal(saved, '');
  assert.equal(prompt().value, 'A second question');
  freshDraft();
  assert.equal(prompt().value, CODEX_PELICAN_DEFAULT_PROMPT);

  select('custom');
  edit(PELICAN_BENCHMARKS.candy);
  await click('pelican.pinPrompt');
  assert.equal(saved, PELICAN_BENCHMARKS.candy);
  freshDraft();
  assert.equal(prompt().value, PELICAN_BENCHMARKS.candy);
  await click('pelican.unpinPrompt');
  assert.equal(saved, '');
});

test('loads latest Pelican model presets, includes persistent effort, and auto-configures the 6.3 Astra degradation probe', async (t) => {
  const store = useCodexPelicanStore;
  const freshDraft = () => store.setState(store.getInitialState(), true);
  freshDraft();
  t.after(freshDraft);
  const presets = [
    {
      id: 'preset-gpt-6-3-astra',
      name: 'GPT-6.3 Astra',
      model: 'gpt-6.3-astra',
      allowed_reasoning_efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
      default_reasoning_effort: 'medium',
    },
    {
      id: 'preset-gpt-6-2-sol',
      name: 'GPT-6.2 Sol',
      model: 'gpt-6.2-sol',
      allowed_reasoning_efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      default_reasoning_effort: 'medium',
    },
    {
      id: 'preset-gpt-6-1-sol',
      name: 'GPT-6.1 Sol',
      model: 'gpt-6.1-sol',
      allowed_reasoning_efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      default_reasoning_effort: 'medium',
    },
  ];
  const h = loadHookModule(new URL('./PelicanSetup.tsx', import.meta.url), {
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '../../../stores/useCodexPelicanStore': {
      useCodexPelicanStore: Object.assign(
        (select: (state: ReturnType<typeof store.getState>) => unknown) => select(store.getState()),
        { getState: store.getState },
      ),
    },
    '../../../stores/useCodexAccountStore': { useCodexAccountStore: () => [] },
    '../../../services/codexWakeupService': {
      getCodexPelicanModelPresets: async () => presets,
      getCodexWakeupState: async () => ({ model_presets: [] }),
    },
    '../../../hooks/useDurableUiSetting': { useDurableUiSetting: () => '' },
    '../../../utils/durableUiSettings': {
      CODEX_PELICAN_PINNED_PROMPT_KEY: 'pinned-prompt',
      async saveDurableUiSetting() {},
    },
    '../../ModalErrorMessage': { useModalErrorState: () => ({ clear() {}, set() {} }), ModalErrorMessage: () => null },
    '../../SingleSelectDropdown': { SingleSelectDropdown: () => null },
    './PelicanProviderSetup': { PelicanProviderSetup: () => null },
  });
  t.after(h.unmount);
  h.render(() => h.exports.PelicanSetup({ mask: (value: string) => value }));
  await settlePromises();

  const find = (match: (node: ReactElement<Record<string, any>>) => boolean) => {
    const node = elements(h.flush()).find(match);
    assert.ok(node);
    return node.props;
  };

  assert.equal(store.getState().draft.model, 'gpt-6.3-astra');
  const modelDropdown = find(node => node.props.ariaLabel === 'pelican.model' && Array.isArray(node.props.options));
  assert.deepEqual(
    modelDropdown.options.map((option: { label: string }) => option.label),
    ['GPT-6.3 Astra', 'GPT-6.2 Sol', 'GPT-6.1 Sol'],
  );

  const effortDropdown = () => find(node => node.props.ariaLabel === 'pelican.effort');
  assert.ok(effortDropdown().options.some((option: { value: string }) => option.value === 'persistent'));

  // Switch away to an older model first, then select the degradation probe benchmark.
  find(node => node.props['data-field'] === 'model').onChange({ target: { value: 'gpt-6-astra' } });
  assert.equal(store.getState().draft.model, 'gpt-6-astra');

  const benchmarkDropdown = () => find(node => node.props.ariaLabel === 'pelican.benchmark');
  assert.equal(benchmarkDropdown().options[0].value, 'degradedProbe');
  benchmarkDropdown().onChange('degradedProbe');
  assert.equal(store.getState().draft.prompt, DEGRADED_PROBE_PROMPT);
  assert.equal(store.getState().draft.model, DEGRADED_PROBE_MODEL);
  assert.equal(store.getState().draft.effort, DEGRADED_PROBE_EFFORT);

  // Switching back to a normal benchmark restores normal default effort instead of leaving persistent active.
  benchmarkDropdown().onChange('candy');
  assert.equal(store.getState().draft.prompt, PELICAN_BENCHMARKS.candy);
  assert.equal(store.getState().draft.effort, 'medium');
});

test('grades 6.3 Astra Persistent degradation probe across normal, degraded 5.6-luna disabled rejection, and inconclusive errors', () => {
  assert.deepEqual(
    gradePelicanDegradationProbe({
      prompt: DEGRADED_PROBE_PROMPT,
      model: 'gpt-6.3-astra',
      effort: 'persistent',
      status: 'completed',
    }),
    { status: 'normal' },
  );

  const curlyQuoteError = "[Unsupported value: ‘disabled’ is not supported with the ‘gpt-6.3-astra’ model. Supported values are: ‘none’, ‘low’, ‘medium’, ‘high’, ‘xhigh’, and ‘max’.]";
  assert.deepEqual(
    gradePelicanDegradationProbe({
      prompt: 'custom user question',
      model: 'gpt-6.3-astra',
      effort: 'persistent',
      status: 'failed',
      error: curlyQuoteError,
    }),
    { status: 'degraded', detail: curlyQuoteError },
  );

  const httpError = "HTTP 400: Unsupported value: 'disabled' is not supported with the 'gpt-6.3-astra' model. Supported values are: 'none', 'low', 'medium', 'high', 'xhigh', and 'max'.";
  assert.equal(
    gradePelicanDegradationProbe({
      prompt: DEGRADED_PROBE_PROMPT,
      model: 'gpt-6.3-astra',
      effort: 'disabled',
      status: 'failed',
      error: httpError,
    })?.status,
    'degraded',
  );

  const rateLimitError = 'HTTP 429: You have hit your usage limit.';
  assert.deepEqual(
    gradePelicanDegradationProbe({
      prompt: DEGRADED_PROBE_PROMPT,
      model: 'gpt-6.3-astra',
      effort: 'persistent',
      status: 'failed',
      error: rateLimitError,
    }),
    { status: 'inconclusive', detail: rateLimitError },
  );

  // Ordinary non-persistent runs on 6.3 Astra must not be graded as degradation probes.
  assert.equal(
    gradePelicanDegradationProbe({
      prompt: PELICAN_BENCHMARKS.candy,
      model: 'gpt-6.3-astra',
      effort: 'medium',
      status: 'completed',
    }),
    null,
  );
});
