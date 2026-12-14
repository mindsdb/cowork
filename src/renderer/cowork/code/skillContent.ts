/* A SKILL.md's text split into its YAML front matter's fields and its body,
   as Code mode's skill modal and Factory's reader of a team skill show it. */
export interface ParsedSkillContent {
  body: string;
  metadata: Array<{ label: string; value: string }>;
}

export function parseSkillContent(content: string): ParsedSkillContent {
  if (!content.startsWith('---\n')) return { body: content, metadata: [] };
  const closing = content.indexOf('\n---', 4);
  if (closing < 0) return { body: content, metadata: [] };

  const metadata = content.slice(4, closing).split('\n').flatMap((line) => {
    const separator = line.indexOf(':');
    if (separator < 1) return [];
    const label = line.slice(0, separator).trim().replace(/-/g, ' ');
    const value = line.slice(separator + 1).trim();
    return label && value ? [{ label, value }] : [];
  });
  return { metadata, body: content.slice(closing + 4).trimStart() };
}
