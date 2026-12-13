import { invoke } from '@tauri-apps/api/core';
import type { InstanceProfile } from '../types/instance';
import { createPlatformInstanceService } from './platform/createPlatformInstanceService';

const service = createPlatformInstanceService('antigravity_legacy');

export const getInstanceDefaults = service.getInstanceDefaults;
export const listInstances = service.listInstances;
export const createInstance = service.createInstance;
export const updateInstance = service.updateInstance;
export const deleteInstance = service.deleteInstance;
export const startInstance = service.startInstance;
export const stopInstance = service.stopInstance;
export const closeAllInstances = service.closeAllInstances;
export const openInstanceWindow = service.openInstanceWindow;

export async function switchInstanceAccount(
  instanceId: string,
  accountId: string,
  launch: boolean,
): Promise<InstanceProfile> {
  return await invoke<InstanceProfile>('antigravity_legacy_start_instance', {
    instanceId,
    accountId,
    launch,
  });
}
