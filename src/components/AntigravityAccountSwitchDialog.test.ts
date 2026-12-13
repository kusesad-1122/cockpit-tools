import assert from 'node:assert/strict';
import test from 'node:test';
import { Children, isValidElement, type ReactNode } from 'react';
import { loadHookModule, settlePromises } from '../../tests/helpers/reactHookHarness';

type ElementProps = {
  children?: ReactNode;
  value?: string;
  options?: Array<{ value: string; label: string }>;
  onChange?: (value: string) => void;
  onClick?: () => void;
};

function findByProp<K extends keyof ElementProps>(
  node: ReactNode,
  key: K,
): ElementProps[] {
  if (!isValidElement<ElementProps>(node)) return [];
  const hits = node.props[key] !== undefined ? [node.props] : [];
  return [
    ...hits,
    ...Children.toArray(node.props.children).flatMap((child) => findByProp(child, key)),
  ];
}

test('AntigravityAccountSwitchDialog routes default vs named clone switches independently', async (t) => {
  const calls: string[] = [];
  const noop = () => {};
  const instances = [
    { id: '__default__', name: '', isDefault: true, running: true, bindAccountId: 'acc-main' },
    { id: 'clone-uuid-2', name: 'acc2', isDefault: false, running: true, bindAccountId: 'acc-old' },
  ];
  const accounts = [
    { id: 'acc-main', email: 'main@example.test' },
    { id: 'acc-old', email: 'old@example.test' },
    { id: 'acc-target', email: 'target@example.test' },
  ];

  type DialogProps = {
    renderClientDetails?: (client: string, disabled: boolean) => ReactNode;
    onLaunch: (client: string, options: Record<string, unknown>) => Promise<void>;
    onSwitchOnly?: (client: string) => Promise<void>;
  };

  const fixture = loadHookModule(new URL('./AntigravityAccountSwitchDialog.tsx', import.meta.url), {
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '../utils/privacy': {
      isPrivacyModeEnabledByDefault: () => false,
      maskSensitiveValue: (value: string) => value,
    },
    '../services/antigravityLegacyInstanceService': {
      switchInstanceAccount: async (instanceId: string, accountId: string, launch: boolean) => {
        calls.push(`named:${instanceId}:${accountId}:${launch}`);
      },
    },
    '../stores/useAccountStore': {
      useAccountStore: Object.assign(
        (selector: (state: { accounts: typeof accounts }) => unknown) => selector({ accounts }),
        {
          getState: () => ({
            fetchAccounts: async () => { calls.push('refresh:accounts'); },
            fetchCurrentAccount: async (target: string) => { calls.push(`refresh:current:${target}`); },
          }),
        },
      ),
    },
    '../stores/useAntigravityLegacyInstanceStore': {
      useAntigravityLegacyInstanceStore: () => ({
        instances,
        loading: false,
        fetchInstances: async () => { calls.push('refresh:instances'); },
      }),
    },
    './SingleSelectDropdown': {
      SingleSelectDropdown: () => null,
    },
    './AntigravityLaunchDialog': {
      AntigravityLaunchDialog: () => null,
    },
  });
  t.after(fixture.unmount);

  const renderDialog = () =>
    fixture.render(() =>
      fixture.exports.AntigravityAccountSwitchDialog({
        accountId: 'acc-target',
        accountEmail: 'target@example.test',
        account: { label: 'target@example.test', badge: null },
        initialClient: 'antigravity',
        onClose: noop,
        onLaunchDefault: async (client: string) => { calls.push(`default:launch:${client}`); },
        onSwitchOnlyDefault: async (client: string) => { calls.push(`default:only:${client}`); },
        onNamedSwitched: (name: string, email: string, launch: boolean) => {
          calls.push(`toast:${name}:${email}:${launch}`);
        },
      }),
    );

  const getDialogProps = (node: ReactNode) => {
    assert.ok(isValidElement<DialogProps>(node));
    return node.props;
  };

  const dialogProps1 = getDialogProps(renderDialog());
  const details1 = dialogProps1.renderClientDetails?.('antigravity', false);
  const dropdown1 = findByProp(details1, 'options')[0];
  assert.ok(dropdown1?.options);
  assert.equal(dropdown1.value, '__default__');
  assert.deepEqual(
    Array.from(dropdown1.options, (o) => o.value),
    ['__default__', 'clone-uuid-2'],
  );

  // Default selection still invokes default main-instance switch.
  await dialogProps1.onLaunch('antigravity', {});
  assert.ok(calls.includes('default:launch:antigravity'));

  // Select clone acc2 and test both launch and switch-only.
  dropdown1.onChange?.('clone-uuid-2');
  const dialogProps2 = getDialogProps(fixture.flush());
  await dialogProps2.onLaunch('antigravity', {});
  await dialogProps2.onSwitchOnly?.('antigravity');
  await settlePromises();

  assert.ok(calls.includes('named:clone-uuid-2:acc-target:true'));
  assert.ok(calls.includes('toast:acc2:target@example.test:true'));
  assert.ok(calls.includes('named:clone-uuid-2:acc-target:false'));
  assert.ok(calls.includes('toast:acc2:target@example.test:false'));
  assert.ok(!calls.includes('default:only:antigravity'));
});
