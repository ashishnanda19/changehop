/** One screen of the phone: what scrolls, and below it what can be done. */
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { Link } from "@astryxdesign/core/Link";
import { List, ListItem } from "@astryxdesign/core/List";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import type { ReactNode } from "react";
import { Part, Said } from "../parts";
import type { Command } from "./types";

export function Screen({ children, footer, banner, hasBack = false }: { children: ReactNode; footer?: ReactNode; banner?: ReactNode; hasBack?: boolean }) {
  return (
    <Layout
      height="fill"
      contentWidth={640}
      header={banner}
      content={
        <LayoutContent padding={4}>
          <VStack gap={6}>
            {hasBack && (
              <HStack>
                <Link href="#/">Back</Link>
              </HStack>
            )}
            {children}
          </VStack>
        </LayoutContent>
      }
      footer={
        footer ? (
          <LayoutFooter hasDivider padding={4} label="What you can do">
            <HStack gap={3} justify="end" wrap="wrap">
              {footer}
            </HStack>
          </LayoutFooter>
        ) : undefined
      }
    />
  );
}

const TONES = { good: ["success", "success"], bad: ["error", "error"], look: ["warning", "warning"], plain: ["info", "secondary"] } as const;
export type Tone = keyof typeof TONES;

/** Sentences of the core, each with how it is meant. Nothing when there are none. */
export function Facts({ title, facts }: { title: string; facts: { tone: Tone; text: string }[] }) {
  if (!facts.length) return null;
  return (
    <Part title={title}>
      <List edge="flush" hasDividers>
        {facts.map((f, i) => (
          <ListItem key={i} align="first-line" startContent={<Icon icon={TONES[f.tone][0]} color={TONES[f.tone][1]} size="sm" />} label={<Text><Said>{f.text}</Said></Text>} />
        ))}
      </List>
    </Part>
  );
}

export const facts = (tone: Tone, texts: string[]) => texts.map((text) => ({ tone, text }));
export const ran = (commands: Command[]) => commands.map((c) => ({ tone: (c.ok === null ? "look" : c.ok ? "good" : "bad") as Tone, text: c.text }));

export const Words = ({ title, texts }: { title: string; texts: string[] }) =>
  texts.length ? (
    <Part title={title}>
      {texts.map((t, i) => (
        <Text as="p" key={i}>
          <Said>{t}</Said>
        </Text>
      ))}
    </Part>
  ) : null;
