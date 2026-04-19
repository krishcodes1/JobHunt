import CodeMirror from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';
import React from 'react';

export function MarkdownEditor(props: { value: string; onChange: (v: string) => void; height?: number }) {
  return <CodeMirror value={props.value} height={`${props.height ?? 400}px`}
    extensions={[markdown()]} onChange={props.onChange} />;
}
