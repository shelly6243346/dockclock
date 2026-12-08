# DockClock

DockClock is a detention and accessorial recovery desk for small US trucking fleets. It turns hours waiting at a dock into a documented claim: the rate-confirmation terms, a free-time clock, a broker notice a person approves, and a packet that can be tracked until it is paid, disputed, or short-paid.

![DockClock demo app showing fictional live stops, free-time countdowns, and detention notice drafts](docs/screenshot.png)

## Pain point

Drivers sit at shippers and receivers past the free time on the rate confirmation, often about two hours. The proof is scattered. Arrival, check-in, and check-out live in texts, photos of a stamped bill of lading, and email. Many confirmations also require the broker to be told when detention starts, inside a short window. The notice is late, or the claim is never assembled, so detention, layover, lumper reimbursement, and truck ordered not used (TONU) do not get billed.

## Target users

Owner-operators and small US trucking fleets, up to about 50 trucks, plus the dispatcher or back-office person who has to get accessorials paid. The product is a desk for that person, not a brokerage operating system. A human approves every outbound draft. The demo does not send email.

## Why it's fundable now

Detention is already measured in public research, and recent private rounds show investors funding AI operators and carrier software for the long tail of small fleets. The figures below are the sources' own numbers. This page does not add estimates of its own.

- The American Transportation Research Institute's September 2024 report, [Costs and Consequences of Truck Driver Detention](https://truckingresearch.org/wp-content/uploads/2024/09/ATRI-Costs-and-Consequences-of-Truck-Driver-Detention-09-2024.pdf), estimates unreimbursed detention cost per driver per year of about $5,104 for truckload and $6,173 for refrigerated carriers. It finds that detention fees cover less than half of detention costs for refrigerated and truckload operations.
- The [US DOT Office of Inspector General report on driver detention](https://www.oig.dot.gov/sites/default/files/FMCSA%20Driver%20Detention%20Final%20Report.pdf) estimated that detention reduced truckload drivers' annual earnings by $1.1–1.3 billion and carriers' net income by $250.6–302.9 million.
- Evos raised a $9M pre-seed (AlleyWatch, October 2026) for AI operators for freight brokers, carriers, and 3PLs, noting that 99.3% of US motor carriers run fewer than 100 trucks: [Evos on AlleyWatch](https://www.alleywatch.com/2026/10/evos-autonomous-operators-logistics-ai-agentic-operations-platform-urav-shah/).
- Moneiva raised a $3.1M seed (November 16, 2026) for AI operators in logistics and trucking: [Fortune press release](https://fortune.com/press-releases/moneiva-raises-3-1-million-supply-chain-automation-2026-11-16/).
- Datatruck raised a $12M Series A (January 2026) for an AI-native TMS for carriers: [Datatruck Series A](https://www.datatruck.io/blog/datatruck-raises-series-a).

DockClock sits in the gap those products leave open: not a full TMS and not a broker's agent, but the detention file for the fleet that does not have a claims department.

## How to run

There is no install and no build. The site is static HTML, CSS, and JavaScript.

- Open `index.html` in a browser (double-click it, or any `file://` URL). The demo app is `app/index.html`, also linked as "Open demo" on the marketing page.
- GitHub Pages: serve the **main** branch from the site root (`/`). Links are relative, so the same files work on a project site or a user site. An empty `.nojekyll` file is included so Pages serves the files as they are.
- The waitlist form checks name, email, fleet size, and role, then stores entries in this browser under `localStorage` key `dockclock.waitlist.v1`. Nothing is sent to a server. Entries can be deleted from the form.
- The demo book is fictional and labeled sample data. It is stored under `dockclock.demo.v1`. **Reset sample data** in the app restores the original book.
- Prices on the marketing page are hypothetical. They are labeled **Example pricing — not an offer**. There is no checkout.
- The "AI" in the demo is a rules parser on the Rate confirmations screen. It is labeled as a demo. It reads free time, hourly rate, notice window, cap, layover, lumper, and TONU from pasted text. It does not call a model and it does not read PDFs.
- Claim math is dwell past free time, rounded up to the next 15 minutes, times the hourly rate, stopped at a cap when the rate confirmation has one. A person approves the notice and the claim email. Marking something sent only updates the sample book.

## Next steps

A production desk would take check-in and check-out from driver taps and ELD geofences, read bill of lading and proof of delivery stamps from photos, and hand an approved draft to the carrier's own mailbox for a person to send. It would still not send on its own. Later work is settlement export, separate dispatcher and back-office permissions, and broker-portal status. None of that is in this static demo.
