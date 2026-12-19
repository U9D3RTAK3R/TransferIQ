import { NativeModule, requireOptionalNativeModule } from 'expo';
import type { CellPermissionStatus, CellSnapshot } from './CellLocator.types';

declare class CellLocatorNativeModule extends NativeModule<Record<string, never>> {
  isSupported(): Promise<boolean>;
  getPermissionStatus(): Promise<CellPermissionStatus>;
  getCellSnapshotAsync(): Promise<CellSnapshot>;
}

const nativeModule = requireOptionalNativeModule<CellLocatorNativeModule>('CellLocator');

export default nativeModule;
