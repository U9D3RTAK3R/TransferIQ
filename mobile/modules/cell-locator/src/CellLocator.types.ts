export type CellRadioType = 'NR' | 'LTE' | 'WCDMA' | 'GSM' | 'UNKNOWN';

export interface CellTowerReading {
  radioType: CellRadioType;
  isRegistered: boolean;
  mcc: string | null;
  mnc: string | null;
  tacOrLac: number | null;
  cellId: number | null;
  rsrp: number | null;
  dbm: number | null;
  level: number | null;
}

export type CellSnapshotSource = 'requestCellInfoUpdate' | 'getAllCellInfo';

export interface CellSnapshot {
  timestamp: string;
  source: CellSnapshotSource;
  simState: string;
  networkOperatorName: string | null;
  cells: CellTowerReading[];
}

export interface CellPermissionStatus {
  fineLocation: 'granted' | 'denied';
  locationServicesEnabled: boolean;
}
