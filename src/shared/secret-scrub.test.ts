import { describe, expect, it } from 'vitest';
import { scrubSecrets, scrubTerminalLine } from './secret-scrub';

describe('scrubSecrets', () => {
  it('masks the shapes the log scrub always did, and AWS access key ids', () => {
    expect(scrubSecrets('Authorization: Bearer abcdefghijklmnop')).toBe('Authorization: Bearer [redacted]');
    expect(scrubSecrets('key sk-proj-ABCDEFGH12345678 here')).toBe('key [redacted] here');
    expect(scrubSecrets('ghp_abcdefghijklmnop1234')).toBe('[redacted]');
    expect(scrubSecrets('AWS AKIAIOSFODNN7EXAMPLE used')).toBe('AWS [redacted] used');
    expect(scrubSecrets(null)).toBe('');
  });
});

describe('scrubTerminalLine (contract v1.7)', () => {
  it('masks exports, flags and pasted keys', () => {
    expect(scrubTerminalLine('export OPENAI_API_KEY=sk-live-1234567890abcdef')).toBe('export OPENAI_API_KEY=[redacted]');
    expect(scrubTerminalLine('export STRIPE_KEY=rk_live_51Habcdefgh')).toBe('export STRIPE_KEY=[redacted]');
    expect(scrubTerminalLine('GITHUB_TOKEN: "ghp_abcdefghijklmnop1234"')).toMatch(/^GITHUB_TOKEN: "\[redacted\]/);
    expect(scrubTerminalLine('mysql -u root --password hunter2222')).toBe('mysql -u root --password [redacted]');
    expect(scrubTerminalLine('password hunter2222')).toBe('password [redacted]');
    expect(scrubTerminalLine('curl -H "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.e30.abc"')).not.toMatch(/eyJhbGci/);
    expect(scrubTerminalLine('the key is aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5')).toBe('the key is [redacted]');
  });

  it('leaves what a form needs, hashes, uuids and paths as they are', () => {
    for (const line of [
      'name: Ada Lovelace', 'email: ada@example.com', 'company: Acme', '$ cat ~/Desktop/card.txt',
      'commit 3f9a1c2b7d4e5f60718293a4b5c6d7e8f9a0b1c2', 'id 123e4567-e89b-12d3-a456-426614174000',
      '/Users/someone/Library/Application Support/Code/User/settings.json', 'keyboard shortcuts: on', 'tokens used: 1200',
    ]) expect(scrubTerminalLine(line)).toBe(line);
  });
});
