import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { CheckboxInput } from "@astryxdesign/core/CheckboxInput";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { Link } from "@astryxdesign/core/Link";
import { List, ListItem } from "@astryxdesign/core/List";
import { Section } from "@astryxdesign/core/Section";
import { StackItem } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Token } from "@astryxdesign/core/Token";
import { VStack } from "@astryxdesign/core/VStack";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { GitBranch } from "lucide-react";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { addressOf } from "./address";
import { AskDialog, type Asked } from "./AskDialog";
import { EndpointCard } from "./Endpoint";
import { AgentMark, ChangeMark } from "./marks";
import { Part, Said, TroubleNote, Waiting } from "./parts";
import { useAnswer } from "./state";
import type { Change, Changes, Code, Project, Target } from "./types";
import { ago, count, statusLine } from "./words";

const BREAKS = 8;
// Loaded when somebody asks for the code.
const CodeDiff = lazy(async () => ({ default: (await import("@astryxdesign/core/CodeDiff")).CodeDiff }));

export function ChangePage({ project, id, version, onDone, isPhone = false }: { project: Project; id: string; version: number; onDone: () => void; isPhone?: boolean }) {
  const fresh = useAnswer<Change>("change", project.path, { id }, version);
  const { data: changes } = useAnswer<Changes>("changes", project.path, {}, version);
  const [shown, setShown] = useState<Change | null>(null);
  const [receivers, setReceivers] = useState<string[] | null>(null);
  const [over, setOver] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [asked, setAsked] = useState<Asked | null>(null);

  // What the person reads stays. A newer version of it is shown when they ask for it.
  // A decision, from here or from somewhere else, is shown at once: there is nothing left to decide.
  const isStale = shown !== null && fresh.data !== null && fresh.data.seen !== shown.seen && fresh.data.status === shown.status;
  const show = (c: Change) => {
    setShown(c);
    setReceivers(null);
    setOver([]);
  };
  useEffect(() => {
    if (fresh.data && !isStale) setShown(fresh.data);
  }, [fresh.data, isStale]);

  const back = (show: "waiting" | "history") => (isPhone ? <Link href="#/">Back</Link> : <Link href={addressOf({ page: "changes", show, project: project.path })}>All changes</Link>);
  if (fresh.trouble) {
    return (
      <Page>
        <VStack gap={6}>
          {back("waiting")}
          <Heading level={1}>Change {id}</Heading>
          <TroubleNote trouble={fresh.trouble} />
        </VStack>
      </Page>
    );
  }
  if (!shown) return <Page><Waiting label={`Loading ${id}`} /></Page>;

  const c = shown;
  const waiting = changes?.waiting.map((w) => w.id) ?? [];
  const at = waiting.indexOf(c.id);
  const to = (other: string | undefined) => (other ? addressOf({ page: "change", id: other, project: project.path }) : null);
  const next = to(waiting.filter((w) => w !== c.id)[Math.max(at, 0)] ?? waiting.find((w) => w !== c.id));
  const decides = statusLine(c) === "waiting";
  const chosen = receivers ?? c.targets.filter((t) => t.sent).map((t) => t.id);
  const start = (action: Asked["action"], verb: string, params: Record<string, unknown> = {}) => setAsked({ project: project.path, action, verb, id: c.id, params: { id: c.id, seen: c.seen, ...params } });

  return (
    <>
      <Page
        footer={
          decides ? (
            <LayoutFooter hasDivider padding={4} label="Your decision">
              <HStack gap={3} paddingInline={4} vAlign="center" wrap="wrap">
                <StackItem size="fill" className="note">
                  {c.waits ? <TextInput label={`Note for ${c.from.name}, if you reject`} isLabelHidden placeholder={`Note for ${c.from.name}, if you reject`} value={note} onChange={setNote} size="lg" /> : <Text weight="medium">Approve it as it is now?</Text>}
                </StackItem>
                {c.waits && <Button label="Reject" variant="destructive" size="lg" isDisabled={isStale} onClick={() => start("reject", "Reject", note.trim() ? { note: note.trim() } : {})} />}
                <Button label={chosen.length ? "Approve and send" : "Approve"} variant="primary" size="lg" isDisabled={isStale} onClick={() => start("approve", chosen.length ? "Approve and send" : "Approve", { ...(receivers ? { to: receivers } : {}), ...(over.length ? { over } : {}) })} />
              </HStack>
            </LayoutFooter>
          ) : undefined
        }
      >
        <VStack gap={6}>
          <HStack gap={3} vAlign="center" justify="between">
            {back(decides ? "waiting" : "history")}
            {at >= 0 && waiting.length > 1 && (
              <HStack gap={1} vAlign="center">
                <Text type="supporting" hasTabularNumbers>
                  {at + 1} of {waiting.length} waiting
                </Text>
                <Step label="Previous change" icon="chevronLeft" href={to(waiting[at - 1])} />
                <Step label="Next change" icon="chevronRight" href={to(waiting[at + 1])} />
              </HStack>
            )}
          </HStack>
          {isStale && <Banner status="warning" title={`${c.from.name} changed ${c.id} while you read it`} description="You cannot decide about this version any more." endContent={<Button label="Show the new version" onClick={() => show(fresh.data!)} />} />}
          {c.link && <Banner status="info" title={c.statusText} description="There is nothing to decide about this one." endContent={<Button label={`Open ${c.link}`} href={to(c.link)!} />} />}
          {c.approvalProblem && <Banner status="error" title={c.approvalProblem} description="If you did not approve it, something wrote to changehop's database directly. If you want it, read it and approve it now." />}
          <HStack gap={8} vAlign="start" className="change-columns">
            <StackItem size="fill" className="change-main">
              <VStack gap={8}>
                <Head change={c} onUndo={isPhone ? null : () => start("undo", "Undo the approval of")} />
                {c.contradictions.map((x) => (
                  <Section key={x.id} variant="muted" padding={4}>
                    <VStack gap={3}>
                      <Text weight="medium">
                        Contradicts <Link href={to(x.id)!}>{x.id}</Link> from {x.from.name}, about {x.what}
                      </Text>
                      <Text as="p">{x.plain}</Text>
                      {c.waits && <CheckboxInput label={`Choose ${c.id} over ${x.id}${x.status === "pending" ? `, and refuse ${x.id}` : ""}`} value={over.includes(x.id)} onChange={(on) => setOver(on ? [...over, x.id] : over.filter((o) => o !== x.id))} />}
                    </VStack>
                  </Section>
                ))}
                {c.endpoints.length > 0 && (
                  <Part title="What changes">
                    {c.endpoints.map((e) => (
                      <EndpointCard key={`${e.method} ${e.path}`} endpoint={e} waits={c.waits} />
                    ))}
                  </Part>
                )}
                {c.items.length > 0 && <Lines title="Beyond the API" lines={c.items.map((i) => [i.text, i.breaking ? "Breaking" : null])} />}
                {c.waits && <Risks change={c} />}
                {c.decisions.length > 0 && <Lines title="Decisions it records" lines={c.decisions.map((d) => [d.decision, d.why ? `Why: ${d.why}` : null])} />}
                {c.drafts.length > 0 && <Lines title="Includes" lines={c.drafts.map((d) => [`${d.id}: ${d.summary}`, null])} />}
                {c.replaces.length > 0 && <Lines title="Replaces" lines={c.replaces.map((d) => [`${d.id}: ${d.summary}`, null])} />}
                <CodePart key={c.id} project={project.path} id={c.id} version={version} />
              </VStack>
            </StackItem>
            <VStack gap={8} className="change-side" as="aside">
              <Receivers change={c} chosen={chosen} onChoose={setReceivers} onSend={isPhone ? null : (t) => start("send", "Send", { to: t.id })} />
              <Checked change={c} />
            </VStack>
          </HStack>
        </VStack>
      </Page>
      {asked && (
        <AskDialog
          asked={asked}
          next={asked.action === "approve" || asked.action === "reject" ? next : null}
          onDone={onDone}
          onClose={(done) => {
            setAsked(null);
            if (done) setNote("");
          }}
        />
      )}
    </>
  );
}

function Page({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  const isNarrow = useMediaQuery("(max-width: 40rem)");
  return <Layout height="fill" contentWidth={1120} content={<LayoutContent padding={isNarrow ? 4 : 8}>{children}</LayoutContent>} footer={footer} />;
}

const Step = ({ label, icon, href }: { label: string; icon: "chevronLeft" | "chevronRight"; href: string | null }) => (
  <IconButton label={label} icon={<Icon icon={icon} size="sm" />} variant="ghost" {...(href ? { href } : { isDisabled: true })} />
);

function Head({ change: c, onUndo }: { change: Change; onUndo: (() => void) | null }) {
  return (
    <HStack gap={4} vAlign="start">
      <ChangeMark change={c} />
      <VStack gap={3}>
        <VStack gap={1}>
          <Heading level={1} textWrap="balance">
            {c.summary}
          </Heading>
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Token label={c.breaking ? "Breaking" : "Not breaking"} color={c.breaking ? "red" : "blue"} />
            {c.canUndo && <Token label="Approved automatically" color="yellow" />}
            <Text color="secondary">
              From {c.from.name}, {ago(c.createdAt)}
            </Text>
          </HStack>
        </VStack>
        {c.reason && (
          <Text type="large" as="p" color="secondary">
            Why: {c.reason}
          </Text>
        )}
        {!c.waits && !c.link && (
          <Text as="p">
            {c.statusText}
            {c.rejectReason ? `. Your note: ${c.rejectReason}` : ""}
          </Text>
        )}
        {c.canUndo && onUndo && (
          <HStack>
            <Button label="Undo this approval" variant="destructive" onClick={onUndo} />
          </HStack>
        )}
      </VStack>
    </HStack>
  );
}

const Lines = ({ title, lines }: { title: string; lines: [string, string | null][] }) => (
  <Part title={title}>
    <List hasDividers edge="flush">
      {lines.map(([text, more], i) => (
        <ListItem key={i} label={<Text>{text}</Text>} description={more ? <Text type="supporting" as="p">{more}</Text> : undefined} />
      ))}
    </List>
  </Part>
);

/** Three answers, never two: "not checked" must not look like "fine". */
type Verdict = "good" | "bad" | "unknown";
const VERDICTS = { good: ["success", "success"], bad: ["error", "error"], unknown: ["info", "secondary"] } as const;

const Fact = ({ verdict, title, more }: { verdict: Verdict; title: string; more?: string | null }) => (
  <ListItem align="first-line" startContent={<Icon icon={VERDICTS[verdict][0]} color={VERDICTS[verdict][1]} size="sm" />} label={<Text weight="medium">{title}</Text>} description={more ? <Text type="supporting" as="p"><Said>{more}</Said></Text> : undefined} />
);

function Risks({ change: c }: { change: Change }) {
  return (
    <Part title="What could break if you approve">
      <List edge="flush" hasDividers>
        {c.breaks?.slice(0, BREAKS).map((b, i) => <Fact key={i} verdict="bad" title={`${b.file}, line ${b.line}`} more={`It ${b.message}`} />)}
        {c.breaks && c.breaks.length > BREAKS && <Fact verdict="bad" title={`And ${c.breaks.length - BREAKS} more`} more="See changehop check in a terminal." />}
        {c.breaks?.length === 0 && !c.breaksNote && <Fact verdict="good" title="changehop found no frontend code that breaks" more="It checks paths, methods and field names, not behaviour." />}
        {c.breaksNote && <Fact verdict="unknown" title={c.breaks ? c.breaksNote : "Not checked"} more={c.breaks ? null : c.breaksNote} />}
        {c.unreadFolders.length > 0 && <Fact verdict="unknown" title={`changehop cannot read the code in ${c.unreadFolders.join(", ")}`} more="So it did not check it." />}
      </List>
    </Part>
  );
}

function Checked({ change: c }: { change: Change }) {
  const unread = c.gitNotes.find((n) => n.kind === "not-checked");
  return (
    <Part title="Checked">
      <List edge="flush">
        {unread ? (
          <Fact verdict="unknown" title="Files not compared" more={unread.text} />
        ) : c.gitNotes.length === 0 ? (
          <Fact verdict="good" title="Files really changed" more={`git shows changes in ${c.files.length === 1 ? c.files[0] : `all ${c.files.length} files it lists`}.`} />
        ) : (
          // Changes that became one can bring the same note twice.
          [...new Set(c.gitNotes.map((n) => n.text))].map((text) => <Fact key={text} verdict="bad" title="git disagrees" more={text} />)
        )}
        {c.tests ? (
          <Fact verdict={c.tests.ok ? "good" : "bad"} title={c.tests.ok ? "Your commands passed" : "Your commands failed"} more={`${c.tests.commands.filter((x) => c.tests!.ok || !x.ok).map((x) => x.command).join(", ")}, ${ago(c.tests.at)}`} />
        ) : (
          <Fact verdict="unknown" title="Tests not run" more={c.testsNote} />
        )}
        {c.branch && (
          <ListItem
            align="first-line"
            startContent={<Icon icon={GitBranch} color="secondary" size="sm" />}
            label={<Text weight="medium">Branch {c.branch}</Text>}
            description={
              <Text type="supporting" as="p">
                {c.commit ? `Commit ${c.commit.slice(0, 7)}` : "No commit yet"}
                {c.uncommitted ? ", with changes not committed" : ""}
              </Text>
            }
          />
        )}
      </List>
    </Part>
  );
}

function Receivers({ change: c, chosen, onChoose, onSend }: { change: Change; chosen: string[]; onChoose: (ids: string[]) => void; onSend: ((t: Target) => void) | null }) {
  const isOpen = statusLine(c) === "waiting";
  if (c.targets.length === 0 || (!isOpen && c.status !== "approved")) {
    return (
      <Part title={isOpen ? "Goes to" : "Went to"}>
        <Text color="secondary">{isOpen ? "No other agent is set up here." : "No agent."}</Text>
      </Part>
    );
  }
  if (isOpen) {
    return (
      <Part title="Goes to, once approved">
        <VStack gap={3}>
          {c.targets.map((t) => (
            <HStack key={t.id} gap={3} vAlign="center">
              <AgentMark agent={t} />
              <CheckboxInput label={t.name} description={t.sent ? undefined : t.why} value={chosen.includes(t.id)} onChange={(on) => onChoose(c.targets.map((x) => x.id).filter((id) => (id === t.id ? on : chosen.includes(id))))} />
            </HStack>
          ))}
        </VStack>
      </Part>
    );
  }
  return (
    <Part title="Went to">
      <List edge="flush">
        {c.targets.map((t) => {
          const applied = c.applied.find((a) => a.id === t.id);
          return (
            <ListItem
              key={t.id}
              startContent={<AgentMark agent={t} />}
              label={<Text weight="medium">{t.name}</Text>}
              description={
                <Text type="supporting" as="p">
                  {!t.sent ? `Not sent: ${t.why}` : applied ? `Applied it ${ago(applied.at)}` : "Has not applied it yet"}
                </Text>
              }
              endContent={t.sent || !onSend ? undefined : <Button size="sm" label={`Send to ${t.name}`} onClick={() => onSend(t)}>Send</Button>}
            />
          );
        })}
      </List>
    </Part>
  );
}

function CodePart({ project, id, version }: { project: string; id: string; version: number }) {
  const [isOpen, setIsOpen] = useState(false);
  const { data, trouble } = useAnswer<Code>(isOpen ? "code" : null, project, { id }, version);
  return (
    <Part title="The code">
      <HStack gap={3} vAlign="center">
        <Button label={isOpen ? "Hide code" : "Show code"} aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)} />
        {data?.from && <Text type="supporting">Compared with {data.from}, {count(data.files.length, "file", "files")}</Text>}
      </HStack>
      {trouble && <TroubleNote trouble={trouble} />}
      {isOpen && !data && !trouble && <Waiting label="Loading the code" />}
      {data?.note && <Text color="secondary">{data.note}</Text>}
      {data?.files.map((f) => (
        <VStack gap={2} key={f.path}>
          {f.note && <Text type="supporting">{f.path}: {f.note}</Text>}
          {f.diff && (
            <Suspense fallback={<Waiting label="Loading the code" />}>
              <CodeDiff source={{ patch: f.diff, path: f.path }} language="plaintext" />
            </Suspense>
          )}
        </VStack>
      ))}
    </Part>
  );
}
