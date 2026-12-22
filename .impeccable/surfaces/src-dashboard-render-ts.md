---
version: 1
slug: "src-dashboard-render-ts"
primary_target: "src/dashboard/render.ts"
related_targets: ["src/dashboard/style.css"]
---

# Surface brief: bridge dashboard

- **Scope:** `bridge dashboard`, a local server-rendered web page (no JavaScript) bound to 127.0.0.1: Waiting (pending changes), a change page, History, Agents, Requirements.
- **Mode:** Operate.
- **Audience and job:** one developer glancing between agent tasks. Opens it when an agent says it published, understands the change in plain English, stamps it (approve or reject), closes it. History, agents and requirements are secondary.
- **Must avoid (user):** looking like SaaS analytics; hiding the decision; showing code before asked; being playful.
- **Constraints:** no JavaScript (CSP forbids scripts); WCAG 2.2 AA; meaning never by colour alone; code (shapes, files, commits) only inside a closed disclosure; approve requires "I have read this change".

## Direction contract

THESIS: A change is a declaration crossing from one agent to another, and the developer is the officer who stamps it. The page refuses the category default of a grey admin dashboard of cards, tiles and charts.

OWN-WORLD: Customs green top bar (#1f4b3f) over a pale form-green ground; declarations on lighter form stock ruled in dark ink, with numbered boxes and small capital box labels. Two inks plus one stamp colour per state: stamp blue for cleared, stamp red for refused and breaking. No shadows, no rounded chrome; the form's rules are the structure. Two type sizes; rank by weight, capitals and rules. Change codes (c12) are the address everywhere.

STORY: The developer sees how many declarations wait, reads boxes 1 to 5 in plain English (what changed, why, requirement, net change for the other agent, what could break), ticks "I have read this change" and approves or rejects with a note. Afterwards a stamp sits in the stamp slot and in History.

FIRST VIEWPORT: Top bar with bridge, Waiting (n), History, Agents, Requirements and the repo and branch. Left two thirds: the first pending declaration in full, with box 6 "Your decision" (checkbox, Approve and send, Reject with note) beside the empty stamp slot, and the lifecycle strip at its foot. Right rail: what each agent did last, then recent stamps.

FORM: Customs declaration with officer's stamp; grounded list position 3 of 7; seed:79f48dff0320c12a. Raises: two type sizes (timetable rack); strict inks (data field); no chrome (metro); codes as addresses (convention catalog); fixed lifecycle strip (botanical folio).

FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"

## Open decisions
- None for the look. Signature move: the stamp, which appears only where a human decided.
