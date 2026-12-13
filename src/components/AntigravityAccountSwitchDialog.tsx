import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { switchInstanceAccount } from '../services/antigravityLegacyInstanceService';
import type { AntigravityCliLaunchOptions } from '../services/accountService';
import { useAccountStore } from '../stores/useAccountStore';
import { useAntigravityLegacyInstanceStore } from '../stores/useAntigravityLegacyInstanceStore';
import type { AntigravityLaunchClient } from '../utils/antigravityRuntimeTarget';
import { isPrivacyModeEnabledByDefault, maskSensitiveValue } from '../utils/privacy';
import { AntigravityLaunchDialog } from './AntigravityLaunchDialog';
import { SingleSelectDropdown } from './SingleSelectDropdown';

const DEFAULT_INSTANCE_ID = '__default__';

interface Props {
  accountId: string;
  accountEmail: string;
  account: { label: string; badge: ReactNode };
  initialClient: AntigravityLaunchClient;
  primaryLabel?: (client: AntigravityLaunchClient) => string;
  onClose: () => void;
  onLaunchDefault: (
    client: AntigravityLaunchClient,
    options: AntigravityCliLaunchOptions,
  ) => Promise<void>;
  onSwitchOnlyDefault?: (client: AntigravityLaunchClient) => Promise<void>;
  onPrepareCopy?: () => Promise<void>;
  onSyncStandaloneAcp?: () => Promise<void>;
  onNamedSwitched?: (instanceName: string, accountEmail: string, launch: boolean) => void;
}

export function AntigravityAccountSwitchDialog({
  accountId,
  accountEmail,
  account,
  initialClient,
  primaryLabel,
  onClose,
  onLaunchDefault,
  onSwitchOnlyDefault,
  onPrepareCopy,
  onSyncStandaloneAcp,
  onNamedSwitched,
}: Props) {
  const { t } = useTranslation();
  const [privacyMode] = useState(isPrivacyModeEnabledByDefault);
  const [selectedInstanceId, setSelectedInstanceId] = useState<string>(DEFAULT_INSTANCE_ID);
  const accounts = useAccountStore((state) => state.accounts);
  const { instances, loading, fetchInstances } = useAntigravityLegacyInstanceStore();

  useEffect(() => {
    void fetchInstances();
  }, [fetchInstances]);

  const namedInstances = instances.filter((item) => !item.isDefault);
  const activeInstanceId =
    selectedInstanceId !== DEFAULT_INSTANCE_ID &&
    namedInstances.some((item) => item.id === selectedInstanceId)
      ? selectedInstanceId
      : DEFAULT_INSTANCE_ID;
  const selectedNamedInstance =
    activeInstanceId === DEFAULT_INSTANCE_ID
      ? undefined
      : namedInstances.find((item) => item.id === activeInstanceId);

  const instanceOptions = [
    {
      value: DEFAULT_INSTANCE_ID,
      label: `${t('instances.defaultName')}（主号）`,
    },
    ...namedInstances.map((item) => {
      const bound = item.bindAccountId
        ? accounts.find((acc) => acc.id === item.bindAccountId)
        : undefined;
      const boundLabel = bound ? maskSensitiveValue(bound.email, privacyMode) : undefined;
      const statusSuffix = item.running ? ' · 运行中' : '';
      return {
        value: item.id,
        label: boundLabel
          ? `${item.name} (${boundLabel})${statusSuffix}`
          : `${item.name}${statusSuffix}`,
      };
    }),
  ];

  async function runNamedSwitch(launch: boolean) {
    if (!selectedNamedInstance) return;
    await switchInstanceAccount(selectedNamedInstance.id, accountId, launch);
    const accountStore = useAccountStore.getState();
    void Promise.allSettled([
      fetchInstances(),
      accountStore.fetchAccounts(),
      accountStore.fetchCurrentAccount('antigravity'),
    ]);
    onNamedSwitched?.(selectedNamedInstance.name, accountEmail, launch);
  }

  return (
    <AntigravityLaunchDialog
      accountId={accountId}
      account={account}
      initialClient={initialClient}
      primaryLabel={primaryLabel}
      onClose={onClose}
      renderClientDetails={(client, disabled) => {
        if (client !== 'antigravity') return null;
        return (
          <div className="antigravity-launch-instance-details">
            <div className="client-launch-account">
              <span>{t('instances.columns.instance')}</span>
            </div>
            <SingleSelectDropdown
              value={activeInstanceId}
              options={instanceOptions}
              onChange={setSelectedInstanceId}
              ariaLabel={t('instances.columns.instance')}
              placeholder={t(loading ? 'common.loading' : 'instances.defaultName')}
              disabled={disabled}
            />
            {selectedNamedInstance ? (
              <p className="client-launch-hint">
                独立分身切号：仅写入分身「{selectedNamedInstance.name}」的隔离凭据并重启该分身，主号额度与登录态完全不受影响。
              </p>
            ) : namedInstances.length === 0 ? (
              <p className="client-launch-hint">
                提示：先在左侧「多开实例 → Antigravity」导入已有分身或新建空白分身，即可在此下拉框直接选择独立分身切号。
              </p>
            ) : null}
          </div>
        );
      }}
      onLaunch={async (client, options) => {
        if (client === 'antigravity' && selectedNamedInstance) {
          await runNamedSwitch(true);
          return;
        }
        await onLaunchDefault(client, options);
      }}
      onSwitchOnly={
        onSwitchOnlyDefault
          ? async (client) => {
              if (client === 'antigravity' && selectedNamedInstance) {
                await runNamedSwitch(false);
                return;
              }
              await onSwitchOnlyDefault(client);
            }
          : undefined
      }
      onPrepareCopy={onPrepareCopy}
      onSyncStandaloneAcp={selectedNamedInstance ? undefined : onSyncStandaloneAcp}
    />
  );
}
