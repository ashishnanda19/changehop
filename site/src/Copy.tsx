/** A command, and a button that copies it. */
import { VStack } from "@astryxdesign/core/VStack";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [isCopied, setCopied] = useState(false);
  useEffect(() => {
    if (!isCopied) return;
    const back = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(back);
  }, [isCopied]);
  const copy = () => navigator.clipboard.writeText(text).then(() => setCopied(true), () => {});
  return (
    <>
      <button type="button" className="copy needs-js" onClick={copy} aria-label={label}>
        {isCopied ? <Check aria-hidden size={16} strokeWidth={2.5} /> : <Copy aria-hidden size={16} strokeWidth={1.75} />}
      </button>
      <span role="status" className="command-said">
        {isCopied ? "Copied" : ""}
      </span>
    </>
  );
}

export const Command = ({ before, text, label = `Copy ${text}` }: { before: string; text: string; label?: string }) => (
  <VStack className="command">
    <span className="command-for">{before}</span>
    <code>{text}</code>
    <CopyButton text={text} label={label} />
  </VStack>
);
