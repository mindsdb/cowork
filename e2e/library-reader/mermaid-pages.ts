import cases from './mermaid-cases.json';

function fence(language: string, source: string) {
  return ['```' + language, source, '```'].join('\n');
}

export const sequence = cases.sequence.join('\n');
export const verticalFlow = 'flowchart TD\nA --> B --> C --> D --> E --> F --> G --> H --> I --> J --> K --> L';

function paragraphs(section: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${section} paragraph ${index + 1}.`);
}
export const fallbacks = [
  { title: 'Invalid diagram', language: 'mermaid', source: cases.malformed },
  {
    title: 'Over the node limit', language: 'mermaid',
    source: ['flowchart TD', ...Array.from({ length: cases.overNodes }, (_, i) => 'Node' + i)].join('\n'),
  },
  {
    title: 'Over the byte limit', language: 'mermaid',
    source: 'flowchart TD\nA[Sample]\n%% ' + 'x'.repeat(cases.overBytes),
  },
  { title: 'Chart source', language: 'chartjs', source: cases.chart },
];

export function mermaidFixture(params: URLSearchParams, version = 3): { title: string; body: string } | null {
  const title = cases.title;
  const blocks = ['# ' + title, cases.introduction];
  switch (params.get('scenario')) {
    case 'mermaid-plain':
      blocks.push(fence('text', 'This page contains a code example.'));
      break;
    case 'mermaid-sequence':
      blocks.push(fence('mermaid', sequence));
      break;
    case 'mermaid-sizes':
      blocks.push(fence('mermaid', verticalFlow), fence('mermaid', sequence));
      break;
    case 'mermaid-linked': {
      const earlier = params.has('long') ? paragraphs('Earlier', 30) : [];
      // The button is line 3 and the heading follows the diagram's closing fence.
      const targetLine = 10 + earlier.length * 2;
      blocks[1] = `[Jump to target](library:page-findings#L${targetLine})`;
      blocks.push(...earlier, fence('mermaid', verticalFlow), '## Target heading');
      break;
    }
    case 'mermaid-versions':
      if (version >= 5) blocks.push('Text inserted before the diagram.');
      blocks.push(fence('mermaid', verticalFlow), ...paragraphs('Discussion', 26),
        '## Source example', fence('text', verticalFlow), ...paragraphs('Appendix', 30));
      if (version >= 4) blocks.push('An unrelated final paragraph.');
      break;
    case 'mermaid-mixed':
      blocks.push(fence('mermaid', sequence));
      for (const item of fallbacks) blocks.push('## ' + item.title, fence(item.language, item.source));
      break;
    case 'mermaid-network': {
      const port = Number(params.get('probePort'));
      if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('Expected a loopback probe port');
      const label = `<img src='http://127.0.0.1:${port}/mermaid/legend/image.png' alt='Legend'>`;
      blocks.push(fence('mermaid', sequence), fence('mermaid', `flowchart LR\nA["${label}"] --> B[Done]`));
      break;
    }
    default:
      return null;
  }
  return { title, body: blocks.join('\n\n') };
}
