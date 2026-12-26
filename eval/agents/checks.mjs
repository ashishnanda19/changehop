/** ✓ and ✗ lines for the scripts in this folder. */
let failed = 0;
let current = "";

export function check(what, ok, detail = "") {
  if (!ok) failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${current}: ${what}${ok || !detail ? "" : `\n      ${String(detail).slice(0, 1500).replace(/\n/g, "\n      ")}`}`);
}

/** Run the named cases, or all of them, one after the other. */
export async function runCases(names, cases) {
  const wanted = names.length ? Object.keys(cases).filter((c) => names.includes(c)) : Object.keys(cases);
  if (!wanted.length) throw new Error(`No such case. There are: ${Object.keys(cases).join(", ")}`);
  for (const name of wanted) {
    current = name;
    try {
      await cases[name]();
    } catch (e) {
      check("ran to its end", false, e.stack);
    }
  }
  console.log(failed ? `${failed} failed.` : "All as expected.");
  process.exitCode = failed ? 1 : 0;
}
