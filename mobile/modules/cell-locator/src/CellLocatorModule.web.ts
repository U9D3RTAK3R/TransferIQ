import { NativeModule, registerWebModule } from 'expo';
import type { CellPermissionStatus, CellSnapshot } from './CellLocator.types';

class CellLocatorWebModule extends NativeModule<Record<string, never>> {
  async isSupported(): Promise<boolean> {
    return false;
  }

  async getPermissionStatus(): Promise<CellPermissionStatus> {
    return {
      fineLocation: 'denied',
      locationServicesEnabled: false,
    };
  }

  async getCellSnapshotAsync(): Promise<CellSnapshot> {
    throw new Error('Cell scanning needs an Android development build (unavailable in Expo Go or on web).');
  }
}

export default registerWebModule(CellLocatorWebModule, 'CellLocator');
