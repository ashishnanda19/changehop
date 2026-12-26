/** A line of code with its colours: strings, words of the language, signs, and everything else. */
const PARTS = /("[^"]*")|(\b(?:const|return|function|export|default|type|string|number|boolean|import|from)\b)|([{}()[\];,<>/=]+)/g;

export function Code({ children }: { children: string }) {
  const all: { text: string; is?: string }[] = [];
  let end = 0;
  for (const m of children.matchAll(PARTS)) {
    if (m.index > end) all.push({ text: children.slice(end, m.index) });
    all.push({ text: m[0], is: m[1] ? "string" : m[2] ? "word" : "sign" });
    end = m.index + m[0].length;
  }
  if (end < children.length) all.push({ text: children.slice(end) });
  return (
    <code>
      {all.map(({ text, is }, i) => (
        <span key={i} data-is={is}>
          {text}
        </span>
      ))}
    </code>
  );
}
