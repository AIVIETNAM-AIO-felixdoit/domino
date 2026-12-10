<p align="center"><img src="docs/banner.jpg" alt="A row of dominoes: red ones have fallen, one green domino stands and stops the chain" width="820"></p>

<h1 align="center">Domino</h1>

<p align="center"><b>Domino shows people which of their accounts would fall if one login gets stolen, and which single fix stops the chain. No passwords, and nothing leaves the browser.</b></p>

<p align="center">
  <a href="https://aivietnam-aio-felixdoit.github.io/domino/"><img alt="Live app" src="https://img.shields.io/badge/live%20app-open-c8402f"></a>
  <a href="https://youtu.be/-57p1q94Mas"><img alt="Demo video" src="https://img.shields.io/badge/demo-video-c8402f"></a>
  <img alt="Plain JavaScript" src="https://img.shields.io/badge/plain-JavaScript-1e1b18">
  <img alt="Works offline" src="https://img.shields.io/badge/works-offline-2e7d5b">
  <img alt="16 tests passing" src="https://img.shields.io/badge/tests-16%20passing-2e7d5b">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-7a7268"></a>
</p>

- 🌐 **[Live app](https://aivietnam-aio-felixdoit.github.io/domino/)**: runs in the browser, no install, no sign-up
- 🧪 **[Sample mode](https://aivietnam-aio-felixdoit.github.io/domino/?sample)**: opens straight on Maya, a made-up student, and saves nothing
- 🎬 **[3-minute video](https://youtu.be/-57p1q94Mas)**: one stolen login, the cascade, and the six-step fix plan
- 🏆 Built during **SafeSpace Hacks** (Devpost, 2026)

## The problem

Students have a lot of accounts, and most of them are wired to each other through recovery:

- One email inbox can reset almost every other account.
- The bank and PayPal send their login codes to one phone number.
- The mobile carrier account can move that number to a new SIM, and it is usually reset by that same email.

So one fake login page can turn into a bank problem. People never see these links. Security advice comes as a flat checklist ("turn on 2FA", "use strong passwords", "update recovery info") that never says **which one thing to fix first**.

Domino is for one moment: *"If my email got phished tonight, what else would I lose, and what should I change first?"*

## What it does

| | |
|---|---|
| **Map** your accounts by name only: where each password reset goes, what the second login step is, whether the password is reused. | ![Map](docs/editor.jpg) |
| **Knock it over.** Pick a realistic start (a fake login page, a SIM swap, a leaked reused password) or click any tile. Domino plays the cascade wave by wave. For the sample student, a phished Gmail takes **13 of 14 accounts in 3 waves**, including PayPal, Venmo and her credit union. | ![Chain](docs/chain.jpg) |
| **Read why.** Every fallen account gets one plain sentence, e.g. *"The password-reset link for Mobile carrier goes to Gmail, and it has no second login step."* Each line has a **This isn't right** button that opens that account's settings so you can correct Domino. | ![Why](docs/why.jpg) |
| **Stop the chain.** Domino tries every change it knows, re-runs every scenario, and ranks the fixes by how much fallout they remove. With a passkey on Gmail, the same attack stops at the first tile. | ![Passkey holds](docs/passkey-holds.jpg) |
| **See the new worst case.** After two fixes (passkey on Gmail, carrier port-out lock), Maya's worst case drops from **13 accounts to 5**, and none of her money accounts are in it. | ![Worst case 5](docs/worst-case-5.jpg) |
| **Follow a plan.** Domino keeps picking the change that removes the most fallout and lists the steps in order, with a bar for each. For Maya, six changes take the fallout score from **67 to 1**, and her money accounts are out of every scenario after step 2. **Print this plan** gives a one-page checklist. | ![Fix plan](docs/plan.jpg) |

## How it addresses the judging criteria

### Safety Benefit

- **Who:** a student with 10 to 20 linked accounts and no security background.
- **Risk:** account takeover that spreads through password resets, text-message codes, reused passwords and SIM swaps.
- **Safer outcome, measured on the sample:** worst realistic case goes from 13/14 accounts (3 money accounts) to 5/14 (0 money accounts) after two changes Domino ranked first and second. The numbers come from the same engine that powers the app and are checked in the tests.

### Practical Functionality

- The whole workflow works end to end: map → scenario → cascade → reasons → ranked fixes → simulate → undo → step-by-step plan → print.
- The engine is deterministic and has no network calls, so the demo cannot fail on an API.
- Errors are handled in the UI (see the table below), and 16 tests cover a normal case, confusing cases and failure cases.

### Trust & Responsible Design

- **Collects less than the problem needs:** account names and settings only. The form has no password field at all, and the sample has no phone numbers or email addresses.
- **Local only:** stored in `localStorage`, export/import as a JSON file, **Wipe my data** in one click, works offline through a service worker. Nothing is sent anywhere.
- **Explains instead of alarming:** each fall has its reason; each hold says why it held.
- **Recoverable:** *This isn't right* corrects a wrong assumption; every simulated fix can be undone.
- **Honest about uncertainty:** the app labels itself a worst-case model and lists what it cannot see (panel *How Domino decides, and what it can't see*).

### Clarity & User Experience

- Three numbered panels: **1 Your accounts → 2 What if… → 3 Stop the chain**.
- Tiles are real buttons with labels for screen readers; the reasons list is the text version of the board.
- Not colour only: fallen tiles also get a "wave N" badge, held tiles get a "held" badge.
- **Slow motion** button for following the waves; `prefers-reduced-motion` turns the animation off.
- Fix cards say where to click in the real service, e.g. *"Ask your carrier for a number transfer PIN or port-out lock."*
- **Your plan, in order** turns the ranking into numbered steps with a falling bar chart. The print view keeps only the plan, so it fits on one page.

## How it works

```mermaid
flowchart LR
  A[Profile: phones + accounts<br/>recovery, 2FA, reused?] --> B[Scenario<br/>phish / SIM swap / leak / takeover]
  B --> C{Wave loop}
  C -->|reset route held AND second step passable| D[Account falls]
  C -->|reused password known AND second step passable| D
  C -->|carrier account held, no port-out lock| E[Number moved]
  D --> C
  E --> C
  C -->|nothing new| F[Result: events + reasons + what held]
  F --> G[Rank fixes: apply each candidate,<br/>re-run every scenario, sort by fallout removed]
  G --> H[Plan: apply the best fix,<br/>rank again, repeat up to 6 steps]
```

- [js/engine.js](js/engine.js): the model, `simulate()`, `rankFixes()`, `planFixes()`, import validation. Pure functions, no DOM.
- [js/app.js](js/app.js): the board, animation, editor dialogs, storage.
- Each wave only uses what the attacker held **at the start of that wave**, so the order on screen is the real order.
- A second step is passable if there is none, or if its code goes to a phone or inbox the attacker already holds. Authenticator apps and passkeys are not. A fake login page is assumed to relay text and email codes in real time; only a passkey stops it.
- Fallout score = accounts lost + 2 × money/identity accounts lost, summed over the realistic scenarios.

## What is real and what is simulated

| Part | Status |
|---|---|
| Cascade engine, scenarios, reasons, fix ranking, fix plan | Real, runs in your browser |
| Your map, storage, export/import, wipe | Real, local only |
| "Simulate this fix" | Simulated: it changes the map, not your real account. The card tells you what to do in the real service. |
| Sample student "Maya" | Fictional data |
| Real accounts | Never touched. Domino does not log in, scan or call any service. |

## Run it

Requirements: any modern browser. For local hosting and tests: Python 3 (static server) and Node.js 20+.

```bash
git clone https://github.com/AIVIETNAM-AIO-felixdoit/domino.git
cd domino
python -m http.server 5173      # then open http://localhost:5173
npm test                        # node --test, no dependencies to install
```

There are no environment variables, keys or build steps. `?sample` in the URL opens the sample without saving anything.

## Tests

`npm test` runs 16 tests on the engine:

| Group | What is checked |
|---|---|
| Normal | Phished Gmail → carrier → number → bank in exactly 3 waves, 13 accounts; every fall has a reason |
| Fixes | Passkey stops phishing at tile 1; port-out lock stops SIM swap and the carrier route; the top 3 fixes each lower total fallout and are sorted; the plan goes down at every step and clears all money accounts by step 2; fixes do not mutate the original |
| Confusing | Reused password vs. authenticator app; leak only hits reused passwords; two inboxes that recover each other do not loop; SMS codes only help an attacker who holds the phone |
| Failure | Bad imports rejected with a readable message; bad links, unknown values and duplicate ids cleaned; deleted account in a scenario; empty profile; sample contains no phone numbers or emails |

Result on the submitted version: **16 passed, 0 failed.**

## Error handling

| Problem | Cause | What happens | Test |
|---|---|---|---|
| Import is not JSON or not a profile | Wrong file | Red banner with the reason, current map untouched | `import rejects things that are not a profile` |
| Import links to accounts that do not exist | Hand-edited file | Links are dropped, impossible settings fixed | `import cleans bad links…` |
| Text-code 2FA but no phone in the map | Incomplete input | Editor refuses to save and says what to add | manual |
| Account deleted while its scenario is shown | Editing mid-demo | Scenario reports "no longer exists" instead of crashing | `a scenario whose account was deleted…` |
| Recovery loop (A resets B, B resets A) | Real-world setup | Terminates, both fall, layout still draws | `two email accounts that recover each other…` |
| Browser blocks storage | Private mode, policy | Banner: the map lasts until the tab closes | manual |
| Offline | No connection | Service worker serves the cached app | manual |

## Limitations

- It is a **worst-case model**. Real services sometimes add checks Domino cannot see (known device, waiting periods, ID checks), so a step shown as falling may be harder in reality.
- It only knows the recovery options you enter. A forgotten backup email is exactly what it cannot guess.
- It treats every authenticator app as safe from reset-link chains and every SMS code as interceptable once the number moves. Real services vary.
- Fix ranking and the plan are greedy: each step takes the best single change after the ones before it. That is not always the best possible set of changes, but every step shown is a real improvement.
- It is a planning aid, not an incident tool. If an account is being taken over right now, contact the service and your bank directly.

## Built during the event

Everything in this repository was written during SafeSpace Hacks 2026: the engine, the interface, the tests, the sample data and the demo video. There is no pre-existing code in it.

## Credits and licenses

- No runtime libraries. Plain HTML, CSS and JavaScript; Node's built-in test runner.
- Badges from [shields.io](https://shields.io).
- Banner image made for this project.
- Code under the [MIT License](LICENSE).
