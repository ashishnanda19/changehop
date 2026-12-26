/*
 * Shows changehop's alerts on the phone. The alert holds only one of these
 * words; the sentences are here, so they cannot say anything about a project.
 * A tap opens the page, and nothing else can be done from an alert.
 */
const SENTENCES = {
  waiting: ["Something waits for your yes", "Open changehop to look at it."],
  needs: ["An agent needs you", "It cannot go on by itself. Open changehop to see why."],
  ended: ["An agent is finished", "Open changehop to see what it did."],
  test: ["The alerts work", "changehop tells you here when something needs you."],
  unpaired: ["This phone was unpaired", "It can approve nothing any more. If it was not you, look at your computer."],
};

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let kind = "";
  try {
    kind = event.data.json().kind;
  } catch {
    // Without a word it says the general sentence: a phone must show something for every alert.
  }
  const [title, body] = Object.hasOwn(SENTENCES, kind) ? SENTENCES[kind] : ["changehop has news", "Open it to look."];
  event.waitUntil(self.registration.showNotification(title, { body, tag: kind || "news", renotify: true }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((open) => {
      const page = open.find((c) => new URL(c.url).pathname === "/");
      return page ? page.focus() : self.clients.openWindow("/");
    }),
  );
});
