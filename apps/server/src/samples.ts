import type { SourceFile, Template } from './domain.ts';

interface Recipe {
  id: string;
  title: string;
  instruction: string;
  path: string;
  before: string;
  after: string;
  checks: string[];
}
interface Sample {
  name: string;
  description: string;
  recipe: Recipe;
  files: SourceFile[];
  image: string;
  command: string[];
}

function ledger(typed: boolean): Sample {
  const ext = typed ? 'ts' : 'js';
  const path = `src/ledger.${ext}`;
  const before = '  return amounts.reduce((sum, amount) => sum + amount);';
  const after = '  return amounts.reduce((sum, amount) => sum + amount, 0);';
  return {
    name: typed ? 'Ledger Toolkit' : 'Ledger Core',
    description: 'A small ledger utility for totaling posted amounts.',
    image: 'node:22-alpine',
    command: ['node', '--experimental-strip-types', '--test', `tests/ledger.test.${ext}`],
    recipe: {
      id: 'empty-ledger', title: 'Handle an empty ledger',
      instruction: 'Fix the ledger so totaling an empty list returns zero. Preserve sums for positive and negative entries.',
      path, before, after, checks: ['totals positive and negative entries', 'returns zero for an empty ledger']
    },
    files: [
      { path, content: `/** Compute the net amount of a list of transactions. */\nexport function total(amounts${typed ? ': number[]' : ''}) {\n${before}\n}\n` },
      { path: `tests/ledger.test.${ext}`, content: `import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { total } from '../src/ledger.${ext}';\n\ntest('totals positive and negative entries', () => {\n  assert.equal(total([12, -2, 5]), 15);\n});\n\ntest('returns zero for an empty ledger', () => {\n  assert.equal(total([]), 0);\n});\n` },
      { path: 'README.md', content: '# Ledger\n\nUtilities for aggregating transactions.\n\nThe total of an empty ledger should be zero.\n' },
      { path: 'package.json', content: '{"type":"module","private":true}\n' }
    ]
  };
}

const before = '    return " ".join(name.split(" "))';
const after = '    return " ".join(name.split())';
export const samples: Record<Template, Sample> = {
  typescript: ledger(true),
  javascript: ledger(false),
  python: {
    name: 'Text Utilities', description: 'Helpers for preparing names and other text for display.',
    image: 'python:3.12-alpine',
    command: ['python', '-B', '-m', 'unittest', 'discover', '-s', 'tests', '-v'],
    recipe: {
      id: 'normalize-name', title: 'Normalize extra whitespace',
      instruction: 'Update the name formatter to collapse spaces and tabs and trim leading and trailing whitespace.',
      path: 'src/formatter.py', before, after, checks: ['preserves a clean name', 'normalizes surrounding spaces and tabs']
    },
    files: [
      { path: 'src/formatter.py', content: `def format_name(name: str) -> str:\n    """Return a display-ready name."""\n${before}\n` },
      { path: 'tests/test_formatter.py', content: 'import unittest\nfrom src.formatter import format_name\n\n\nclass FormatterTests(unittest.TestCase):\n    def test_clean(self):\n        self.assertEqual(format_name("Ada Lovelace"), "Ada Lovelace")\n\n    def test_whitespace(self):\n        self.assertEqual(format_name("  Ada\\t Lovelace  "), "Ada Lovelace")\n' },
      { path: 'README.md', content: '# Text Utilities\n\nSmall helpers for preparing display names.\n' }
    ]
  }
};
