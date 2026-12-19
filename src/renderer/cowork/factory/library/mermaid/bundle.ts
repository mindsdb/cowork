import pin from './windowHash.json';

export async function loadMermaidBundle(): Promise<{ scriptText: string; scriptSha256: string }> {
  const { default: scriptText } = await import('../../../preview/generated/library-mermaid.frame.txt?raw');
  return { scriptText, scriptSha256: pin.sha256 };
}
