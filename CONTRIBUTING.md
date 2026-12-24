# Helping with changehop

Thank you for looking. Problems, ideas and code are all welcome.

- **Something does not work, or you have an idea:** [open an issue](https://github.com/ashishnanda19/changehop/issues/new/choose).
- **A security problem:** report it privately, as [SECURITY.md](SECURITY.md) says.
- **A larger change:** open an issue first, so that nobody builds something that cannot be taken.

## Set it up

You need macOS or Linux, git, and Node 22.13 or later.

```sh
git clone https://github.com/ashishnanda19/changehop.git
cd changehop
npm ci
npm test
```

`npm test` builds changehop and runs every test, in one to two minutes. `npm run typecheck` checks the types. The tests use temporary folders and never your own projects, agents or settings.

To try your version in a small demo project:

```sh
npm run demo -- ~/changehop-demo
```

It prints what to do next. Use `node bin/changehop.js` where the documentation says `changehop`.

## Where things are

| Folder | What is in it |
| --- | --- |
| `src/core` | The rules: changes, approval, checks against git, memory |
| `src/adapters` | One file per agent. [ADAPTERS.md](ADAPTERS.md) says how to add one |
| `src/cli`, `src/mcp`, `src/dashboard` | The commands, the server agents talk to, the review page |
| `app/macos` | The Mac app. Its tests: `npm run build && app/macos/test.sh` |
| `site` | The website |

[SPEC.md](SPEC.md) says what each part should do, and [DECISIONS.md](DECISIONS.md) why it is the way it is.

## What a good change looks like

- **One thing,** with a test that fails without it.
- **Plain words.** Messages say what happened and what to do next.
- **Honest.** changehop never says that something is fine when it did not check it. It says "could not verify".
- **No new package** unless there is no reasonable way without it.

The tests run on GitHub for every pull request, on Linux and macOS.

## What changehop does not take

- Anything that sends a change to another agent without the person's approval, unless they turned that on.
- Anything that stores or sends secrets, `.env` values or an agent's login.
- Accounts, a cloud, tracking or paid services.

By contributing you agree that your work is under the [MIT license](LICENSE).
