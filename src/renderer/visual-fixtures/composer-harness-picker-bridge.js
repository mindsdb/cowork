/* A stand-in for the desktop bridge, set before platform/host reads it, so
   the composer shows its harness picker as it does in the desktop app.
   ?installed=0 reports Claude Code missing, which sets the option's hint.
   Codex is never installed, so a Codex tab's checks refuse. */
const installed = new URLSearchParams(window.location.search).get('installed') !== '0';
window.antontron = {
  factoryLaunch: {
    supportsHostedClaude: () => true,
    supportsEngine: () => true,
    heldSetup: async () => null,
    readMemory: async () => null,
    preflight: async harness => {
      if (harness === 'codex_tab') return [{ code: 'codex_missing', level: 'refusal' }];
      return installed ? [] : [{ code: 'cli_missing', level: 'refusal' }];
    },
  },
  factoryHealth: {
    cliVersions: async () => ({
      claude: installed ? { kind: 'version', version: '2.1.322' } : { kind: 'not_installed' },
      codex: { kind: 'not_installed' },
    }),
  },
};
