/* A stand-in for the desktop bridge, set before platform/host reads it, so
   the composer shows its harness picker as it does in the desktop app.
   ?installed=0 reports Claude Code missing, which sets the option's hint. */
const installed = new URLSearchParams(window.location.search).get('installed') !== '0';
window.antontron = {
  factoryLaunch: {
    supportsHostedClaude: () => true,
    supportsEngine: () => true,
    heldSetup: async () => null,
    readMemory: async () => null,
    preflight: async () => installed ? [] : [{ code: 'cli_missing', level: 'refusal' }],
  },
  factoryHealth: {
    cliVersions: async () => ({
      claude: installed ? { kind: 'version', version: '2.1.322' } : { kind: 'not_installed' },
      codex: { kind: 'not_installed' },
    }),
  },
};
