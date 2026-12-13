import { app } from 'electron';
import { buildKind } from '../cowork-home';
import { getChannel, getCoworkRef } from '../server-source';

/** The macOS checkout, or a preview built against the Factory server. */
export function factoryRunEnabled(): boolean {
  if (process.platform !== 'darwin') return false;
  if (!app.isPackaged) return buildKind() === 'dev';
  return buildKind() === 'preview' && getChannel() === 'git' && getCoworkRef() === 'factory-m0';
}
