"use client";

import { useEffect } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import Placeholder from "@tiptap/extension-placeholder";
import StarterKit from "@tiptap/starter-kit";
import { Bold, Italic, List, ListOrdered, Quote, Strikethrough } from "lucide-react";
import { Toggle } from "@/components/ui/toggle";

function Toolbar({ editor }: { editor: Editor }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      strike: e.isActive("strike"),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      quote: e.isActive("blockquote"),
    }),
  });
  const items = [
    { key: "bold", label: "Bold", icon: Bold, run: () => editor.chain().focus().toggleBold().run() },
    { key: "italic", label: "Italic", icon: Italic, run: () => editor.chain().focus().toggleItalic().run() },
    { key: "strike", label: "Strikethrough", icon: Strikethrough, run: () => editor.chain().focus().toggleStrike().run() },
    { key: "bullet", label: "Bulleted list", icon: List, run: () => editor.chain().focus().toggleBulletList().run() },
    { key: "ordered", label: "Numbered list", icon: ListOrdered, run: () => editor.chain().focus().toggleOrderedList().run() },
    { key: "quote", label: "Quote", icon: Quote, run: () => editor.chain().focus().toggleBlockquote().run() },
  ] as const;

  return (
    <div role="toolbar" aria-label="Formatting" className="flex gap-0.5">
      {items.map(({ key, label, icon: Icon, run }) => (
        <Toggle key={key} size="sm" aria-label={label} pressed={state[key]} onPressedChange={run}>
          <Icon />
        </Toggle>
      ))}
    </div>
  );
}

export function useComposerEditor(initialHtml: string, placeholder: string) {
  return useEditor({
    extensions: [StarterKit.configure({ link: false }), Placeholder.configure({ placeholder })],
    content: initialHtml,
    // Rendered only on the client after the composer opens.
    immediatelyRender: false,
    editorProps: {
      attributes: {
        "aria-label": "Message body",
        "aria-multiline": "true",
        role: "textbox",
        class:
          "prose-email min-h-56 px-4 py-3 font-serif text-[16px] leading-relaxed outline-none focus-visible:outline-none",
      },
    },
  });
}

export function RichTextEditor({ editor, autoFocus }: { editor: Editor | null; autoFocus?: boolean }) {
  useEffect(() => {
    if (editor && autoFocus) editor.commands.focus("start");
  }, [editor, autoFocus]);

  if (!editor) return <div className="min-h-56" aria-hidden />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b px-2 py-1">
        <Toolbar editor={editor} />
      </div>
      <EditorContent editor={editor} className="min-h-0 flex-1 overflow-y-auto" />
    </div>
  );
}
