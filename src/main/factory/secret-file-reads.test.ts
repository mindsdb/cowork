import { describe, expect, it } from 'vitest';
import { secretFileReadInScript, secretFileReadPath } from './secret-file-reads';
import { parseShellScript } from './shell-script';

describe('secretFileReadPath', () => {
  it.each([
    '.env', '.env.local', 'config/.env.production', 'config/.ENV.PRODUCTION', 'keys/secrets.auto.tfvars',
    'key pair/private.pem', '.ssh/id_rsa', '.ssh/id_ed25519_sk', '/etc/ssh/ssh_host_ed25519_key',
    'tls/server-key.pem', 'archive/privkey1.pem', 'client/private_key.pem', 'keys/id_ed25519.pem',
    'certs/tls.key', 'C:\\Project\\.env.local', '/home/me/.claude/.credentials.json',
  ])('identifies the original requested path %s', (path) => {
    expect(secretFileReadPath('Read', { file_path: path })).toBe(path);
    expect(secretFileReadPath('Grep', { path, pattern: 'SETTING' })).toBe(path);
  });

  it.each([
    '.env.example', '.env.sample', '.env.template', 'config/.env.production.example', 'config/.ENV.EXAMPLE',
    '.ssh/id_rsa.pub', 'keys/client.pem.pub', 'keys/client.pub.pem', './public.pem',
    'keys/server-public-key.pem', 'tls/id_ed25519.pub.pem', 'ca-certificates.pem', 'cert.pem', 'chain.pem',
    'fullchain.pem', 'keys/client.pem', 'keys/private.pem.example', 'private.pem/ordinary.pem',
    'credentials.json', '.credentials.json.md', 'README.md', 'tool.env', 'dir/.env.example/README.md', 'folder/.env/',
  ])('leaves ordinary and template input %s free', (path) => {
    expect(secretFileReadPath('Read', { file_path: path })).toBeNull();
    expect(secretFileReadPath('Grep', { path, pattern: '.env' })).toBeNull();
  });

  it.each([
    ['cat -- "folder with spaces/.env"', 'folder with spaces/.env'],
    ['cat -- -fixtures/.env', '-fixtures/.env'],
    ['/usr/bin/cat README.md nested/.env.local | wc -l', 'nested/.env.local'],
    ['cat ~/.claude/.credentials.json', '~/.claude/.credentials.json'],
    ['head -n 3 .env', '.env'], ['tail --lines=5 .env', '.env'],
    ['wc -l ./secrets.auto.tfvars', './secrets.auto.tfvars'],
    ['grep PLACEHOLDER .env', '.env'], ['grep -niFeSETTING -- .env', '.env'],
    ['grep --regexp=SETTING .env.local', '.env.local'],
    ['grep --file=pattern/.env ordinary.txt', 'pattern/.env'],
    ['grep -fpattern/.env ordinary.txt', 'pattern/.env'],
    ['rg -g "*.md" -e SETTING "project/.env.production"', 'project/.env.production'],
    ["sed -n '1p' keys/client.key.pem", 'keys/client.key.pem'],
    ["awk -v key=token '{print NF}' .ssh/id_ed25519", '.ssh/id_ed25519'],
    ['LC_ALL=C grep SETTING config/.env.local', 'config/.env.local'],
    ['FORMAT=text cat < "tls/private key/server-key.pem"', 'tls/private key/server-key.pem'],
    ['true && cat .env', '.env'], ['wc -l < "dir/.env"', 'dir/.env'],
    ['<.env wc -c', '.env'], ['wc -l 3<.env', '.env'],
    ['wc -l 0<>config/.env', 'config/.env'],
  ])('finds the named input in %s', (command, path) => {
    expect(secretFileReadPath('Bash', { command })).toBe(path);
  });

  it.each([
    'cat .env.example', 'grep PLACEHOLDER config/.env.sample', 'cat keys/service.pem.pub',
    'grep .env README.md', 'grep -n -- .env README.md', 'grep -ne .env README.md',
    'grep -ne.env README.md', 'grep --regexp=.env README.md', 'rg -g .env .env README.md',
    'rg --replace .env PATTERN docs/', 'rg --files .env', 'rg --iglob=.env needle docs/',
    'rg --files README.md config/.env',
    'cat README.md > .env', 'wc -l <<< ".env"', 'cat <<EOF\n.env\nEOF',
    'echo "cat .env"', 'printf ".env" | grep -n .env', 'ls .env', 'git status -- .env',
    'cat README.md # cat .env', 'cat "folder/.env/README.md"',
    'KEY_NAME=.env cat README.md', 'LC_ALL=C grep private.pem chain.pem',
    'wc -l < cert.pem', 'cat < ca-certificates.pem > private.pem', 'echo "Use tls/server-key.pem" > notes.txt',
  ])('leaves the request free when it only names a template or mentions the protected name: %s', (command) => {
    expect(secretFileReadPath('Bash', { command })).toBeNull();
  });

  it('checks the alternate shell reading when the parser returns two command lists', () => {
    const script = parseShellScript('cat README.md');
    const alternate = parseShellScript('cat config/.env');
    expect(secretFileReadInScript({ ...script, zsh: alternate.commands })).toBe('config/.env');
  });

  it('reads only the input field for the selected tool', () => {
    expect(secretFileReadPath('Read', { path: '.env' })).toBeNull();
    expect(secretFileReadPath('Grep', { pattern: '.env' })).toBeNull();
    expect(secretFileReadPath('Edit', { file_path: '.env' })).toBeNull();
    expect(secretFileReadPath('Bash', { description: 'cat .env' })).toBeNull();
    expect(secretFileReadPath('Read', null)).toBeNull();
    expect(secretFileReadPath('Bash', { command: [] })).toBeNull();
  });
});
