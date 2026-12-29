import { app } from 'electron';
import { buildKind } from '../cowork-home';
import { getChannel, getCoworkRef } from '../server-source';

/** A checkout, or a preview built against the Factory server, on macOS or Linux. */
export function factoryRunEnabled(): boolean {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return false;
  if (!app.isPackaged) return buildKind() === 'dev';
  return buildKind() === 'preview' && getChannel() === 'git' && getCoworkRef() === 'factory-m0';
}
