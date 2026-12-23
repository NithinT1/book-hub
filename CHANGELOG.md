# Changelog

All notable changes to Book Hub. Versions follow [semantic versioning](https://semver.org): a major version can change how things work, a minor one adds features, a patch fixes bugs.

Each entry says whether you need to **re-upload skills** or **reconnect the connector** after updating (see [Updating](docs/SETUP.md#updating)).

## [2.12.3] — Security tidy-up

**After updating:** if you deploy with your own config file (`wrangler.local.jsonc`), copy the `"ratelimits"` line from `wrangler.jsonc` into it; `npm run deploy` now stops and says so if it's missing. If you use the weekly backup, re-copy `scripts/book-hub-backup.plist.example` for its new log location (optional). No skill re-upload, no reconnect.

- **Dependencies:** `npm audit fix` (a developer tool, vite, and the web framework, hono); `npm audit` is clean. The live hub never ran the affected parts.
- **Sign-in limit can't be switched off by accident:** deploy stops if the config has no rate-limit setting.
- **Security headers on every page**, not only hub pages (signed-out page, export address, sign-in errors).
- **Backups:** the export token no longer shows in the process list; the exported library file is private to you (600); the example schedule logs to `~/Library/Logs`, not the shared `/tmp`.
- **Browser checks:** the temporary copy of a library is deleted even when the run is stopped with Ctrl-C.

## [2.12.2] — A finished book stays finished

**After updating:** nothing to push or reconnect. No skill re-upload.

- **Chat can't un-finish a book any more.** In 2.12.1, telling chat you'd stopped, were reading, archived or hadn't decided on a book marked Finished still changed it and wiped the finished date (for example when chat misread "I'm re-reading it"). Now it stays Finished; a genuine correction ("I never finished it") still works.
- **Backup docs:** the setup guide and Settings now mention the full database backup (`scripts/backup-db.sh`) and warn that scheduled Mac jobs may not write into iCloud Drive or Documents.

## [2.12.1] — Safety fixes

**After updating:** push the changed rules (`node scripts/push-rules.mjs connector-guide quiz`) and reconnect the connector (one new optional field, `correction`, on `set_library_status`). No skill re-upload.

### Fixed
- **Chat can no longer move a book backwards.** "I bought the Kindle too" on a finished book kept it Finished in the hub but reset it to On shelf (and wiped the finished date) in chat. Chat now follows the same rules as the hub's buttons; a genuine correction ("I haven't actually finished it") still works.
- **A Kindle-only book can't be given away**, from chat or from the hub's form.
- **"I bought it" in chat records the date**, like the hub does.
- **Stopped is never lost:** saving a book from chat as Stopped works, merging a Stopped duplicate keeps it, and the connection check counts stopped books.
- **A translation you own or buy is its own book** (as decided on 13 Nov); the connector guide said to merge it.
- **When Open Library is down, Claude is told "couldn't fetch"**, not "found nothing", so it never guesses facts. Calls to Open Library and GitHub give up after 5 seconds; a failed GitHub sign-in says so instead of "this hub belongs to someone else".
- **Backups fail loudly:** the Markdown export script stops with an error when it can't save the file (it reported success before). New `scripts/backup-db.sh` saves a full database copy that can rebuild the hub.

### Added
- **A limit on the public sign-in endpoints** (20 a minute per address), so a stranger can't use up the free plan's daily storage writes. Free, no setup.
- **Security headers** on hub pages: no framing by other sites, no outside scripts, forms post only to the hub. Summary pictures from the web still show; images are fetched without telling their site which page you're on.
- **Logs:** one line per connector tool call and per hub error (tool name, outcome, time), never titles or notes.
- **Checks:** browser end-to-end checks of the core flows (`npm run e2e`), tests for every action from both the hub and chat, behaviour tests for all eight flows, and a pre-push check (type check + tests) that comes with the repo.

## [2.12.0] — Notification bell

No skill or connector changes: update the code and deploy.

### Added
- **🔔 Notifications** in the top bar, with a count of what's new since you last looked. Verdict changes, a reminder for books stopped 30+ days ago, unfinished quizzes and open feedback each come with their own actions and a ✕ to delete. Laptop opens a panel under the bell; phone opens a page. A deleted stopped-book reminder comes back in 30 days.

### Changed
- Home no longer shows the yellow banners, the "Finish your quiz" panel or the feedback tile; they live in the bell.

## [2.11.0] — Long summaries you can read, and Stopped books

**After updating:** re-upload the `book-summary` skill, push the changed rules (`node scripts/push-rules.mjs summary checkin shelf connector-guide`), and reconnect the connector.

### Added
- **Summary reading view:** contents beside the text (a sheet on phones), reading progress and time left, Book or Clean text and three sizes (remembered on the device), a version picker, **Download PDF** and **Improve in Claude**.
- **Richer long summaries:** "Can this summary replace the book?" up front, pictures (the AI's own diagrams and free-to-reuse images), short exact quotes with sources, "What this means for you", a recap with a Book Quiz link, and an honest "Did this summary do the book justice?" at the end. Asking again improves the saved summary instead of starting over.
- **Stopped:** a status for books put down partway. "Stop reading" (under ⋯) asks for a rating and why; the book stays on My shelf under Stopped and leaves your pins. Resume, or a new note, brings it back to Reading. Home and Check-in remind you about stopped books.

### Fixed
- Pictures in summaries and notes now show instead of their code.
- Reading time ignores pictures.

## [2.10.1] — Book Quiz on Home

### Added
- **Book Quiz** button in Home's Ask AI, next to Book details. Type a book name and tap it to start `/book-quiz` for that book.

## [2.10.0] — Pins

### Added
- **Pin to focus:** pin up to 5 books from My shelf (Reading or Not started). Pins sit on top of My shelf in your order (▲▼ to reorder) and come first in Home's "Reading now". Pin and unpin from ⋯ or the book page. With 5 pinned, the hub shows your pins so you can swap one. A pinned book unpins itself when you finish it, give it away or archive it.

## [2.9.0] — Book Quiz

**After updating:** upload the new `book-quiz` skill, and reconnect the connector (a new tool, `save_quiz`). Coming from 2.7, also re-upload the other skills (see 2.8.0).

### Added
- **Book Quiz** (`/book-quiz`): questions on a book's core ideas, then **"You already know: X/10"** and a Verdict (Skip, Read parts, Read, or the new **Practise instead**). Scan first (5 questions), Deep only when the result is unclear.
- Quiz results on the book page (score, idea by idea, what's left for you, history), a "Quiz me" item under ⋯, a Quiz filter in Discover (quizzed skips are hidden), and **Finish your quiz** on Home for quizzes stopped midway.
- **Search on every page:** 🔍 in the top bar (or press **/** on a laptop). Results show your books first, then Archived & Skipped books in their own section, only when they match. Home now starts with Ask AI. Discover's tab icon is now a compass.

## [2.8.0] — Quality, Fit and Verdict

**After updating:** re-upload all skills once, and reconnect the connector (Settings → Connectors → Book Hub → Disconnect, then Connect). Skills now ask the hub for their rules, so later rule changes won't need a re-upload.

### Added
- **Three answers and one decision for every book:** Quality /10 (is it a good book?), Timeless (has it lasted?), Fit /10 with a General or Self label (is it right for you?), and a saved **Verdict**: Read, Read parts, Reread, Idea only, Bench or Skip, plus how to get it.
- **Book page strip** with Status, Verdict, Timeless, Quality and Fit, and "Why these scores" (factors, the belief a book breaks, the mistake it prevents, Verdict history).
- **Your own verdict:** set it on the book page; it's locked until you unlock it.
- **Profile & settings, regrouped:** About me as a reader · How I judge books · Settings · System rules. Every rule has three views (in plain words, rule text, history), says where it's used, and can be reset to the starter.
- **Non-fiction profile** in 8 guided sections: why you read, subjects in and out, what you're working on, values, what makes a book worth it, deal-breakers, originals vs modern books, reading time.
- **Quality rules you can tune:** turn gates on or off and change factor weights in a form.
- **Home set-up card** for new hubs (connect, about me, add your shelf); a pointer from Discover to Ask AI; Discover filters for Verdict and General/Self; "Best first" now uses Quality × Fit; a note on Buy list books whose Verdict changed.

### Changed
- Rules renamed for clarity: `fiction-taste` → `fiction-profile`, `nonfiction-taste` → `nonfiction-profile`, `buy-decision` → `buying-preferences`. The timeless test is now part of `quality-nonfiction`. Your edits and history move with them.
- Ranking: your library never changes the order of a list; it only labels books and flags overlap.
- Earlier buy decisions become each book's starting Verdict.

## [2.7.0] — first public release

Earlier versions were private.

### What's included
- **Connector** for AI chat apps (MCP) with GitHub sign-in, owner only, and no delete tools.
- **Hub website:** Home, Discover (filters, "Best first" order), Buy list (with "At a bookstore now?" checks), My shelf, Notes (notes, reviews, discussions, summaries), Profile & settings.
- **Seven statuses** that move with what you do: Not decided → Buy list → Not started → Reading → Finished, plus Archived and Given away.
- **Recommendations and book details** with Fit, the timeless test, and ratings, prices and endorsements always linked and dated, or "couldn't fetch".
- **★ Most featured:** books that keep coming up across separate requests.
- **Reviews** with labelled fields, rating 0–10 and "would you re-read?"; notes with chapter or page.
- **Your taste:** a form for fiction, non-fiction and buying preferences that sharpens Fit scores.
- **Editable rules** with full version history.
- **Currency setting** with built-in approximate rates; **AI app setting** (Claude, ChatGPT, or copy the request for another app).
- **Export** as Markdown or JSON, plus an optional weekly backup script.
- **Skills** for Claude: `/book-recs`, `/book-details`, `/book-summary`, `/book-discuss`, `/book-store`, `/book-shelf`, `/book-checkin`, `/book-hub-feedback`.
