---
name: changehop
description: A customs declaration for each change between agents, and the developer's stamp on it.
colors:
  ground: "#e9eee6"
  form: "#f6f8f3"
  field: "#ffffff"
  ink: "#1b2420"
  ink-2: "#3d4a44"
  ink-3: "#56625c"
  rule-soft: "#b9c4bc"
  rule-faint: "#9aa79f"
  customs-green: "#1f4b3f"
  customs-green-deep: "#163a30"
  bar-ink: "#f1f6ef"
  bar-ink-2: "#d3e3d9"
  stamp-blue: "#2b3f9e"
  stamp-red: "#b3261e"
typography:
  heading:
    fontFamily: "Public Sans, Helvetica Neue, Arial, sans-serif"
    fontSize: "1rem"
    fontWeight: 800
    lineHeight: 1.5
    letterSpacing: "0.06em"
  body:
    fontFamily: "Public Sans, Helvetica Neue, Arial, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  label:
    fontFamily: "Public Sans, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 800
    lineHeight: 1.5
    letterSpacing: "0.07em"
  small:
    fontFamily: "Public Sans, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  code:
    fontFamily: "IBM Plex Mono, ui-monospace, Menlo, monospace"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
rounded:
  none: "0"
spacing:
  xs: "0.25rem"
  sm: "0.5rem"
  md: "0.75rem"
  lg: "1rem"
  xl: "1.25rem"
  xxl: "2rem"
components:
  button-primary:
    backgroundColor: "{colors.customs-green}"
    textColor: "{colors.bar-ink}"
    rounded: "{rounded.none}"
    padding: "0.625rem 1rem"
  button-primary-hover:
    backgroundColor: "{colors.customs-green-deep}"
  button-plain:
    backgroundColor: "{colors.field}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "0.625rem 1rem"
  button-plain-hover:
    backgroundColor: "{colors.ground}"
  button-refuse:
    backgroundColor: "transparent"
    textColor: "{colors.stamp-red}"
    rounded: "{rounded.none}"
    padding: "0.625rem 1rem"
  button-refuse-hover:
    backgroundColor: "{colors.stamp-red}"
    textColor: "{colors.field}"
  button-small:
    typography: "{typography.small}"
    padding: "0.375rem 0.75rem"
  input:
    backgroundColor: "{colors.field}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.none}"
    padding: "0.375rem 0.5rem"
  top-bar:
    backgroundColor: "{colors.customs-green}"
    textColor: "{colors.bar-ink}"
    height: "3.5rem"
    padding: "0.5rem 2rem"
  declaration:
    backgroundColor: "{colors.form}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
  box:
    padding: "0.5rem 1rem 0.75rem"
  stamp-cleared:
    textColor: "{colors.stamp-blue}"
    typography: "{typography.label}"
    padding: "0.375rem 0.75rem"
  stamp-refused:
    textColor: "{colors.stamp-red}"
    typography: "{typography.label}"
    padding: "0.375rem 0.75rem"
---

# Design System: changehop

## Overview

**Creative North Star: "The Customs Declaration"**

Each change is a declaration that crosses from one agent to another. The developer is the officer who reads it and stamps it. The page is a printed form, not a dashboard. It has no cards, tiles or charts.

The form's ruled lines are the structure. Dark ink rules on pale green form stock make numbered boxes with small capital labels. A customs green bar runs across the top. The only colour beyond the two inks is the stamp: blue when a change is cleared, red when it is refused or breaking. The page has no JavaScript, so nothing moves except a button pressed by one pixel.

Plain English comes first. Code stays inside a closed "Show code" section until the developer opens it. The stamp is the signature mark. It appears only where a person made the decision.

**Key Characteristics:**
- A ruled form with two inks, on pale green stock.
- Numbered boxes 1 to 6, written in plain English.
- A tilted stamp, only where a person decided.
- Square corners and flat paper. No shadows.
- Two type sizes. Rank comes from weight, capitals and rules.
- Change codes (c12) are the address everywhere.

## Colors

Two inks on pale green paper, a customs green for the bar and the main action, and two stamp colours that each mean one thing.

### Primary
- **Customs Green** (#1f4b3f): The top bar, the Approve button, the confirm checkbox and the done steps of the lifecycle strip. **Customs Green Deep** (#163a30) is its hover.

### Tertiary
- **Stamp Blue** (#2b3f9e): Cleared stamps, cleared marks, the success flash and the focus ring.
- **Stamp Red** (#b3261e): Refused stamps, refused marks, the Reject button, error flashes, and the word "Breaking".

### Neutral
- **Ground** (#e9eee6): The page behind the forms, and the plain button hover.
- **Form Stock** (#f6f8f3): Declarations, the ledger, flashes and panels.
- **Field White** (#ffffff): Inputs, buttons and code blocks: the places you write.
- **Ink** (#1b2420): Text and every structural rule.
- **Ink 2** (#3d4a44): Box labels, secondary lines, hints.
- **Ink 3** (#56625c): Times, empty states, the empty stamp slot.
- **Rule Soft** (#b9c4bc): Light row dividers in lists, and lifecycle steps not yet done.
- **Rule Faint** (#9aa79f): The dashed ring of the empty stamp slot only.
- **Bar Ink** (#f1f6ef) and **Bar Ink 2** (#d3e3d9): Text on the green bar, current and other links.

### Named Rules
**The Two Inks Rule.** Text and rules are Ink on Form Stock. Blue and red are stamp colours and mean cleared and refused or breaking. Never use them for decoration.

**The Words Carry Meaning Rule.** Colour never carries meaning alone. "Breaking", "Breaks:", "Cleared" and "Refused" are written. A waiting mark has a dashed underline. A done lifecycle step also has a hidden "(done)" for screen readers.

## Typography

**Sans:** Public Sans (Helvetica Neue, Arial, sans-serif), self-hosted, weights 100 to 900. Plain and civic, like a government form.
**Mono:** IBM Plex Mono 400 (ui-monospace, Menlo, monospace), self-hosted. Used only for code.

### Hierarchy
- **Heading** (800, 1rem, uppercase, 0.06em tracking): The page title. Declaration headings use the same size and weight without capitals.
- **Body** (400 to 700, 1rem, line-height 1.5): Box content. "What changed" is set at 600. Lines of prose stay under 60ch.
- **Label** (700 to 800, 0.8125rem, uppercase, 0.06em to 0.07em tracking): Box labels, rail labels, ledger column heads, the stamp word.
- **Small** (400, 0.8125rem): Times, hints, field labels, the lifecycle strip, rail events.
- **Code** (Plex Mono 400, 0.8125rem): Shapes, files and commits inside Show code.

### Named Rules
**The Two Sizes Rule.** There are two sizes: 1rem and 0.8125rem. Rank comes from weight, capitals and rules, never from a third size.

**The Mono Stays Inside Rule.** Monospace appears only inside Show code.

## Layout

A main column and a 20rem rail with a 2rem gap, up to 92rem wide, padded 1.25rem 2rem 4rem. Pages without a rail use one column up to 72rem.

Inside a declaration, the boxes sit on a two-column grid. Box 1 runs full width. Boxes 2 and 3, then 4 and 5, sit side by side. Box 6 runs full width, with the 17rem stamp slot on its right. The lifecycle strip follows, then Show code. Declarations are 2.5rem apart.

Spacing steps are 0.25, 0.5, 0.75, 1, 1.25 and 2rem.

Breakpoints:
- **64rem:** The rail drops under the main column. Padding drops to 1rem.
- **40rem:** Boxes stack in one column. The stamp slot moves under box 6. The lifecycle strip stacks. The history ledger turns into stacked rows. The repo path on the bar is cut with an ellipsis.

### Named Rules
**The Decision First Rule.** Nothing about requirements or code is open above box 6. Linking a requirement is a closed disclosure in box 3. Code is a closed disclosure below the strip.

**The Fixed Strip Rule.** The lifecycle strip always shows the same steps in the same place: Published, Drafts merged, Stamped, Applied.

## Elevation & Depth

Flat. There are no shadows anywhere. Depth comes from paper colour only: Form Stock on Ground, Field White where you write. The only lift is a button pressed down 1px, which is turned off for reduced motion.

### Named Rules
**The Flat Paper Rule.** No box-shadow, no blur, no gradients. If something needs to stand apart, give it a rule.

## Shapes

Square corners everywhere (0 radius, set on buttons and fields too). The form's rules are the structure:
- **Rule** (1.5px solid Ink): The outside of a declaration, the head of a declaration, buttons, fields, flashes and section tops in the rail.
- **Hairline** (1px solid Ink): Lines between boxes.
- **Soft rule** (1px solid Rule Soft): Dividers between list rows and around code blocks.
- **Step rule** (3px top border): Lifecycle steps, Rule Soft when waiting and Customs Green when done.
- **Dashed ring** (1.5px dashed Rule Faint): The empty stamp slot, labelled "Not yet stamped".

The stamp is the one shape that is not square to the page. It has a 2px border in its own colour and is turned by -1.5, -3, -4 or 2 degrees. The angle comes from the change number, so a stamp looks the same on every visit.

### Named Rules
**The Stamp Means a Person Rule.** A stamp appears only where a person approved or rejected. Changes changehop closed itself (drafts, dropped) get a plain grey mark and the line "No stamp: changehop closed this, not you".

## Components

### Top bar
The customs green band. changehop in 800 weight, then Home, Waiting (n), Sessions, Timeline, Agents, Requirements and Check, then the repo and branch on the right in small type. Links are Bar Ink 2. The current page is Bar Ink, 700, with a 2px underline. Focus rings turn Bar Ink on the bar.

### Declaration
Form Stock with a 1.5px Ink rule. The head shows the change code, who sent it to whom, when, and "Breaking" in red capitals when it breaks. Below sit the numbered boxes: 1 What changed, 2 Why, 3 For requirement, 4 Net change, 5 What could break, 6 Your decision. Each box has a small capital label with its number in Ink and the label in Ink 2.

### Box 6 and the stamp slot
The checkbox "I have read this change" (1.25rem, Customs Green), a one-line note field labelled for the agent who gets it on rejection, then Approve and Reject. On the right is the slot, "For your stamp", with a dashed ring until a stamp lands.

### Stamp
A 2px border box in Stamp Blue (Cleared) or Stamp Red (Refused), with the word in capital labels and the date in tabular figures. It is tilted and sits in the stamp slot, the rail and History.

### Buttons
Square, 1.5px Ink rule, 700 weight, padding 0.625rem 1rem.
- **Primary:** Customs Green fill, Bar Ink text. Hover goes to Customs Green Deep. Used for Approve only.
- **Refuse:** Red outline and red text. Hover fills red with white text.
- **Plain:** Field White. Hover goes to Ground.
- **Small:** 0.8125rem with padding 0.375rem 0.75rem, used inside boxes.
- **Link button:** Underlined Ink 2 small text, for Unlink.
- **Focus:** 3px Stamp Blue outline, 2px offset. **Active:** pressed down 1px.

### Fields
Field White, 1.5px Ink rule, square, 1rem body text, padding 0.375rem 0.5rem. Placeholders are Ink 3. Focus uses the Stamp Blue outline with no offset.

### Lifecycle strip
Four equal steps, each with a 3px top rule, a bold step name and a small detail line.

### Show code
A closed disclosure under the strip. Inside, small capital headings over request and response shapes, net changes, merged drafts, git notes, files and the commit, in Plex Mono on Field White.

### Marks
Small inline state words. Cleared is blue, Refused is red, Waiting is Ink with a dashed underline, and closed by changehop is Ink 3 at normal weight.

### Rail, ledger and log
The rail has two parts with small capital labels: what each agent did last, then recently stamped. The history ledger is a Form Stock table with Ink rules and small capital column heads. The agents log and the requirements list use the same rules and paper.

### Session entry (Home and Sessions)
A Form Stock sheet with an Ink rule. Title in 800: the agent, then what it was about. Then the same six rows every time: You asked, It says it did, Git confirms, You did not ask for, Unfinished, Brief it got. Row labels are Small in 800, in an 11rem column that stacks above the text at 40rem. A row with nothing to say states it in italic Ink 3; it is never left out. Stamp Red marks only a cut-off session, work nobody asked for, and a claim git does not support. File names stay behind "Show files".

### Timeline
Small capital day headings over an Ink rule, then one sentence per event with the time in tabular figures. The search form is a single row of plain fields that wraps.

## Do's and Don'ts

### Do:
- **Do** build every surface as ruled form stock: Form Stock (#f6f8f3) with a 1.5px Ink (#1b2420) rule, hairlines between parts.
- **Do** number the boxes and write their contents in plain English, in short sentences.
- **Do** write state words out: "Breaking", "Cleared", "Refused", "Not yet stamped".
- **Do** use change codes (c12) as links to the change everywhere they appear.
- **Do** keep box 6 and its stamp slot in the first viewport, with nothing about requirements or code open above it.
- **Do** keep Approve behind "I have read this change".

### Don't:
- **Don't** round any corner. Radius is 0.
- **Don't** add shadows, blur or gradients.
- **Don't** add a third type size. Use 1rem and 0.8125rem only.
- **Don't** use monospace outside Show code.
- **Don't** show a stamp where changehop closed a change by itself.
- **Don't** use Stamp Blue or Stamp Red for decoration, or let colour carry meaning alone.
- **Don't** add cards, tiles, charts or anything that looks like SaaS analytics.
- **Don't** add JavaScript or inline styles. The CSP forbids them; variation such as stamp tilt is done with classes.
