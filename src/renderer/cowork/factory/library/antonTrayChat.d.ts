import type { AntonTrayHandoff, AntonTrayReceipt, TraySendOutcome } from '../../../../shared/factory-tray';

export function deliverAntonTray(
  item: AntonTrayHandoff, receipt: (report: AntonTrayReceipt) => Promise<void>,
): Promise<TraySendOutcome>;
