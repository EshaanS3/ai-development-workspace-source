import Editor, { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/editor/browser/coreCommands.js';
import 'monaco-editor/features/find/register.js';
import 'monaco-editor/languages/definitions/javascript/register.js';
import 'monaco-editor/languages/definitions/typescript/register.js';
import 'monaco-editor/languages/definitions/python/register.js';
import 'monaco-editor/languages/definitions/markdown/register.js';
import 'monaco-editor/languages/features/json/register.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker';

self.MonacoEnvironment = {
  getWorker(_module, label) {
    return label === 'json' ? new JsonWorker() : new EditorWorker();
  }
};
loader.config({ monaco });

const language: Record<string, string> = { ts: 'typescript', js: 'javascript', py: 'python', json: 'json', md: 'markdown' };

export default function EditorPane({ path, value, onChange, onSave }: {
  path: string; value: string; onChange: (value: string) => void; onSave: () => void
}) {
  return <Editor
    path={path}
    language={language[path.split('.').at(-1) ?? ''] ?? 'plaintext'}
    value={value}
    theme="workspace"
    loading={<div className="editor-loading">Loading editor…</div>}
    beforeMount={instance => {
      instance.editor.defineTheme('workspace', {
        base: 'vs-dark', inherit: true, rules: [],
        colors: {
          'editor.background': '#161e30', 'editor.foreground': '#d6e1f1',
          'editorLineNumber.foreground': '#65728a', 'editorLineNumber.activeForeground': '#b1bbcf',
          'editor.lineHighlightBackground': '#202b41', 'editorCursor.foreground': '#9be7d6',
          'editor.selectionBackground': '#334c69'
        }
      });
    }}
    onChange={value => onChange(value ?? '')}
    onMount={(editor, instance) => {
      editor.addCommand(instance.KeyMod.CtrlCmd | instance.KeyCode.KeyS, onSave);
    }}
    options={{
      minimap: { enabled: false }, padding: { top: 18, bottom: 14 }, fontSize: 13,
      fontFamily: '"SFMono-Regular", Consolas, "Liberation Mono", monospace', lineHeight: 24,
      overviewRulerLanes: 0, scrollBeyondLastLine: false, wordWrap: 'on', automaticLayout: true,
      tabSize: 2, guides: { indentation: false }, stickyScroll: { enabled: false }, ariaLabel: 'Source editor'
    }}
  />;
}
