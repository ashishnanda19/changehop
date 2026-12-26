import { Button } from "@astryxdesign/core/Button";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { Heading } from "@astryxdesign/core/Heading";
import { Link } from "@astryxdesign/core/Link";
import { Text } from "@astryxdesign/core/Text";
import { Theme } from "@astryxdesign/core/theme";
import { VStack } from "@astryxdesign/core/VStack";
import { Padlock } from "@lucasmarkes/hairline/react";
import { Check, Copy, Download, Plus } from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import builtbyindies from "./badges/builtbyindies.svg";
import macappDirectory from "./badges/macapp-directory.svg";
import macbase from "./badges/macbase.svg";
import { AGENTS, RELEASE, REPO } from "./facts";
import { Features } from "./Features";
import { Flow } from "./Flow";
import { HopBody } from "./Hop";
import { Decide, Job } from "./How";
import { AgentMark, Logo } from "./marks";
import { PauseButton } from "./PauseButton";
import { Scenes } from "./Scenes";
import { Land, Sky } from "./Sky";
import { Steps } from "./Steps";
import { changehopTheme } from "./theme/changehop.js";
import { Uses } from "./Uses";

const DownloadButton = ({ isSmall = false }: { isSmall?: boolean }) => (
  <Button label={isSmall ? "Download" : "Download for Mac"} href={RELEASE.dmg} variant="primary" size={isSmall ? "md" : "lg"} icon={isSmall ? undefined : <Download aria-hidden size={17} strokeWidth={2} />} className={isSmall ? "cta" : "cta cta-lg"} />
);
const GitHubButton = () => <Button label="View on GitHub" href={REPO} size="lg" variant="secondary" className="cta cta-lg cta-quiet" />;

const Top = () => (
  <header className="top">
    <VStack className="wide top-in">
      <a href="#top" className="brand" aria-label="changehop, to the top">
        <Logo isBare />
        changehop
      </a>
      <nav aria-label="Main" className="top-links">
        <a href="#does">What it does</a>
        <a href="#how">How it works</a>
        <a href="#features">Features</a>
        <a href="#privacy">Privacy</a>
        <a href="#install">Install</a>
        <a href="#questions">Questions</a>
      </nav>
      <DownloadButton isSmall />
    </VStack>
  </header>
);

const COMMAND = "npm install -g changehop";

/** For everybody without a Mac, and for Macs without the app. npm refuses Windows, so the label names who it is for. */
function Command() {
  const [isCopied, setCopied] = useState(false);
  useEffect(() => {
    if (!isCopied) return;
    const back = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(back);
  }, [isCopied]);
  const copy = () => navigator.clipboard.writeText(COMMAND).then(() => setCopied(true), () => {});
  return (
    <VStack className="command">
      <span className="command-for">Linux or Mac</span>
      <code>{COMMAND}</code>
      <button type="button" className="needs-js" onClick={copy} aria-label="Copy the command">
        {isCopied ? <Check aria-hidden size={16} strokeWidth={2.5} /> : <Copy aria-hidden size={16} strokeWidth={1.75} />}
      </button>
      <span role="status" className="command-said">
        {isCopied ? "Copied" : ""}
      </span>
    </VStack>
  );
}

/** Every word comes up out of its own line, one after the other. */
const Words = ({ text, from = 0 }: { text: string; from?: number }) =>
  text.split(" ").map((word, i) => (
    <span key={`${i} ${word}`} className="title-word" style={{ "--i": from + i } as CSSProperties}>
      <span>{word}</span>{" "}
    </span>
  ));

const TITLE = "Give your AI agents a task and go rest";

const Hero = () => (
  <section className="hero" id="top">
    <Land id="day" />
    <span className="top-mark" aria-hidden="true" />
    <VStack className="wide hero-words">
      <Heading level={1} color="inherit">
        <Words text={TITLE} />
      </Heading>
      <VStack>
        <Text as="p" color="inherit" className="lead">
          Use any coding agents you like. They hand the work to each other, check it and fix it, until it is done or they need you.
        </Text>
        <VStack className="buttons">
          <DownloadButton />
          <GitHubButton />
        </VStack>
        <Command />
      </VStack>
    </VStack>
    <VStack className="wide">
      <Flow />
    </VStack>
  </section>
);

/** A heading in two sentences: what it is, and quieter what it means. */
function Part({ id, title, more, children, className = "" }: { id?: string; title: string; more: string; children: ReactNode; className?: string }) {
  return (
    <section id={id} className={`wide part ${className}`}>
      <VStack className="part-head" data-words="">
        <Heading level={2}>
          <Words text={title} />
          <span className="more">
            <Words text={more} from={title.split(" ").length} />
          </span>
        </Heading>
      </VStack>
      {children}
    </section>
  );
}

const PRIVACY = [
  ["No server", "No account, no analytics, no tracking."],
  ["Secrets are filtered", "Keys and passwords are taken out. A filter can miss one, so keep them out of chats too."],
  ["Your agents are different", "They still send what they read to their own companies."],
] as const;

const STEPS = [
  ["Drag it to Applications", "Open the download, then move it over."],
  ["Press Open Anyway", "macOS stops the app once. You let it in."],
  ["Follow the app", "It ticks what you have and helps with the rest."],
] as const;

const QUESTIONS = [
  ["What happens when they get stuck?", "Each agent has four tries for its part, and the whole job has a time limit. If that is not enough, changehop keeps what works and tells you what is missing. New packages, changes to the database, login, payments and deleting data are off unless you allow them before you start."],
  ["Do they merge or publish anything?", "No. The result waits on a branch of its own until you have looked at it. changehop merges and pushes nothing."],
  ["Does my computer have to stay on?", "Yes, with its lid open. The Mac stays awake while a job runs. Your yes can come from your phone too, over your own Tailscale network. That part is new and has not been tried on a real phone yet."],
  ["Can an agent approve its own change?", "Not in the app: it asks for your fingerprint or your Mac password. If you turn on automatic mode, changes that follow your rules pass without you, and Stop all ends it."],
  ["Does changehop send my code anywhere?", "No. It has no server and no tracking. Your agents send what they read to their own companies, and that includes the updates they get from changehop."],
  ["What does my Mac need?", `${RELEASE.macos} or later, Node ${RELEASE.node} or later, and git. It was tested on macOS 27 with Apple silicon. The app checks for them and helps you install what is missing. Your coding agents have to be installed and signed in already.`],
  ["Which agents does it work with?", "Claude Code, Codex, Cursor, which is now called Grok Build, and Antigravity each have a setup of their own and can do steps of a job. Any other agent that speaks MCP joins with one command: it shares what it changes and asks for what is new, but changehop cannot start it. Claude Code and Antigravity have done real work with changehop. Cursor, Codex and other MCP agents have not been tried with a real project yet."],
  ["Do I need an API key?", "Not for Claude Code, Codex or Antigravity: they use the plan you are signed in with. Claude Code takes its steps in a window that you leave open. To start Cursor by itself, changehop needs your xAI API key."],
  ["How do I get rid of it?", "One command takes it out of a project, another out of every project and off your computer: changehop remove and changehop uninstall. Your own files and settings stay as they were."],
  ["What comes next?", "Numbers. The same tasks with one agent, with several, and with changehop, and how often its checks are right on real open-source projects. They will be published, also if they are bad."],
  ["Why does macOS block the app?", "Apple checks apps whose makers pay for a developer account, and changehop has none yet. You press Open Anyway once for each version. The code is open, and this is the download’s SHA-256:"],
  ["Does it work on Linux or Windows?", "Windows is not supported. On Linux you get the same rules in the terminal, without the app:"],
] as const;

const LINKS = [
  { title: "Product", links: [["What it does", "#does"], ["How it works", "#how"], ["All features", "#features"], ["What it is for", "#uses"], ["Deciding yourself", "#decide"], ["Install", "#install"], ["Download", RELEASE.dmg]] },
  { title: "Learn", links: [["Quickstart", `${REPO}/blob/main/docs/QUICKSTART.md`], ["Troubleshooting", `${REPO}/blob/main/docs/TROUBLESHOOTING.md`], ["Privacy", `${REPO}/blob/main/docs/PRIVACY.md`], ["Security", `${REPO}/blob/main/SECURITY.md`]] },
  { title: "Project", links: [["GitHub", REPO], ["npm", "https://www.npmjs.com/package/changehop"], ["Report a problem", `${REPO}/issues`], ["MIT license", `${REPO}/blob/main/LICENSE`]] },
] as const;

/** Where changehop is listed. The pictures are the sites' own, kept here so that the page loads nothing from them. */
const BADGES = [
  { href: "https://macbase.app/apps/stop-your-ai-agents-from-breaking-each-o?ref=badge", src: macbase, alt: "changehop is featured on MacBase", width: 113, height: 36 },
  { href: "https://macapp.directory/apps/changehop?ref=badge", src: macappDirectory, alt: "Listed on macapp.directory", width: 154, height: 40 },
  { href: "https://builtbyindies.com/products/changehop?utm_source=badge&utm_medium=embed&utm_campaign=live", src: builtbyindies, alt: "Featured on BuiltByIndies", width: 134, height: 40 },
] as const;

const Badges = () => (
  <ul className="badges" aria-label="Where changehop is listed">
    {BADGES.map(({ href, ...picture }) => (
      <li key={href}>
        <a href={href} target="_blank" rel="noopener">
          <img {...picture} loading="lazy" />
        </a>
      </li>
    ))}
  </ul>
);

export function Page() {
  return (
    <Theme theme={changehopTheme} mode="dark">
      <Sky />
      <Top />
      <main>
        <Hero />

        <Part id="agents" className="agents" title="Bring your own agents." more="Two of them, or all at once, on the same project.">
          <ul aria-label="Agents, and when each hears about a change">
            {AGENTS.map((a, i) => (
              <li key={a.id} data-reveal="" style={{ "--i": i } as CSSProperties}>
                <AgentMark id={a.id} />
                <span>
                  <b>{a.name}</b>
                  <span className="quiet">{a.hears}</span>
                </span>
              </li>
            ))}
          </ul>
        </Part>

        <Part id="does" title="Meet Hop." more="Hop carries what one agent knows to the next.">
          <Scenes />
        </Part>

        <Part id="how" title="How it works." more="You start it and read the result. The agents do the middle.">
          <Job />
        </Part>

        <Part id="features" title="Everything it does." more="For one agent or many, on any git project.">
          <Features />
        </Part>

        <Part id="uses" title="What you can use it for." more="Any project where more than one agent works.">
          <Uses />
        </Part>

        <Part id="decide" title="Or decide each step." more="Without a job, nothing reaches another agent before your yes.">
          <Decide />
        </Part>

        <Part id="privacy" title="It stays on your computer." more="changehop runs where your code is." className="split privacy">
          <VStack className="privacy-in" data-reveal="">
            <Padlock theme="dark" play className="lock" aria-hidden />
            <ul>
              {PRIVACY.map(([title, text]) => (
                <li key={title}>
                  <Heading level={3}>{title}</Heading>
                  <Text as="p" color="secondary">
                    {text}
                  </Text>
                </li>
              ))}
            </ul>
          </VStack>
        </Part>

        <Part id="install" title="Three hops to install." more={`Version ${RELEASE.version} is early, free and open source.`}>
          <Steps all={STEPS} />
        </Part>

        <Part id="questions" title="Questions." more="Short answers, before you download." className="split">
          <VStack className="questions" data-reveal="">
            {QUESTIONS.map(([q, a]) => (
              <details key={q} name="questions">
                <summary>
                  {q}
                  <Plus aria-hidden size={18} strokeWidth={1.75} />
                </summary>
                <Text as="p" color="secondary">
                  {a}
                  {q.startsWith("Why") && (
                    <>
                      {" "}
                      <Link href="https://support.apple.com/en-us/102445">What Apple says about it</Link>
                    </>
                  )}
                </Text>
                {q.startsWith("Why") && <CodeBlock code={RELEASE.sha256} hasLanguageLabel={false} isWrapped width="100%" />}
                {q.includes("Linux") && <CodeBlock code={"npm install -g changehop\nchangehop init"} language="bash" hasLanguageLabel={false} width="100%" />}
              </details>
            ))}
          </VStack>
        </Part>

        <section className="end">
          <Land id="dawn">
            <span className="peek">
              <HopBody />
            </span>
          </Land>
          <VStack className="wide">
            <Heading level={2} color="inherit">
              Let your agents work. Go rest.
            </Heading>
            <VStack className="buttons">
              <DownloadButton />
              <GitHubButton />
            </VStack>
            <Badges />
          </VStack>
        </section>
      </main>

      <footer className="foot">
        <VStack className="wide foot-in">
          <VStack className="foot-brand">
            <span className="brand">
              <Logo isBare />
              changehop
            </span>
            <Text as="p" color="secondary">
              Give your AI agents a task and go rest.
            </Text>
            <a className="foot-version" href={`${REPO}/releases`}>
              Version {RELEASE.version}, early release
            </a>
          </VStack>
          {LINKS.map(({ title, links }) => (
            <nav key={title} aria-label={title}>
              <b>{title}</b>
              <ul>
                {links.map(([name, href]) => (
                  <li key={name}>
                    <a href={href}>{name}</a>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </VStack>
        <PauseButton />
      </footer>
    </Theme>
  );
}
