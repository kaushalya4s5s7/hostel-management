# Hostel Management Application — Product Requirements Document

**Version:** 0.1 | **Date:** 26 November 2026 | **Status:** Draft for management review  
**Scope:** India-first residential accommodation SaaS; international benchmarking.  
**Approval:** No scope, price, release date or architecture is approved by this document.

## Table of contents

1. [Executive summary](#1-executive-summary)
2. [Market research](#2-market-research)
3. [Competitor analysis](#3-detailed-competitor-analysis)
4. [Feature comparison](#4-competitor-feature-comparison)
5. [Market gaps](#5-market-gap-analysis)
6. [Product overview](#6-proposed-product-overview)
7. [Roles and permissions](#7-user-roles-and-permissions)
8. [Feature requirements](#8-comprehensive-feature-requirements)
9. [User journeys](#9-end-to-end-user-journeys)
10. [Differentiation](#10-product-differentiation-and-innovation)
11. [UI/UX](#11-uiux-requirements)
12. [Business model](#12-business-model-and-monetization)
13. [Non-functional requirements](#13-non-functional-requirements)
14. [Roadmap](#14-product-development-roadmap)
15. [Success metrics](#15-product-success-metrics)
16. [Risks and dependencies](#16-risks-dependencies-and-mitigation)
17. [Recommendations](#17-final-recommendations)
18. [References](#18-research-references)

## 1. Executive summary

Residential operators need a single reliable record of beds, residents, obligations, payments and operational tasks. Spreadsheets, paper registers and messaging groups can create inconsistent records, missed dues, double allocation and unclear accountability. The proposed product combines commercial accommodation management with configurable institutional supervision, rather than forcing every operator into one workflow.

**Recommendation:** begin with private hostels and PGs of roughly 30–300 beds, then expand into colleges, schools and co-living portfolios. This is a hypothesis, not approved strategy. Prioritize complete check-in-to-checkout workflows, accurate financial records, migration and resident self-service. Institutional releases require safety and guardian controls before admitting minors.

Research shows strong existing competition, including inexpensive rental software and mature student housing platforms. Differentiation should rest on trustworthy settlements, reliable payments, accessible operations and low administrative effort, not feature count. India’s higher education enrolment was provisionally 4.46 crore in 2022–23 across 60,380 institutions [R15]; these are education ecosystem indicators, not hostel demand or software TAM. No reliable nationwide count of addressable independent operators was established.

**Evidence policy:** V = advertised capability verified in a public source, not independently tested; S = secondary directory evidence; H = hypothesis/recommendation; U = unknown. Prior research observations are retained with explicit caveats. Public pages were rechecked selectively on 26 November 2026. No authenticated competitor tests or primary interviews were performed. Prices exclude unspecified charges and require written quotations.

## 2. Market research

| Segment | Buyer / users | Needs | Adoption and opportunity hypothesis |
|---|---|---|---|
| School boarding | Principal, institution, wardens, guardians | Supervision, safeguarding, roll calls, leave, meals, health, fees | High trust requirements; procurement and child privacy increase launch complexity |
| College/university | Registrar, housing director, finance, students | Academic allocations, semester billing, gate activity, ERP, residence life | Larger contracts; seasonal admissions and complex approvals |
| Private hostel | Owner, manager, residents | Rent, deposits, occupancy, expenses, maintenance | Suitable commercial pilot; measurable cash-flow and time savings |
| PG | Owner or small team, tenants | Quick onboarding, UPI, WhatsApp, utilities, vacancies | Price-sensitive; low training and setup tolerance |
| Co-living | Portfolio operator, property managers | Cross-property oversight, leads, profitability, standardized workflows | Higher integration and reporting expectations |

International student housing emphasizes applications, room selection, residence life and welfare; hospitality PMS emphasizes nightly reservations, bed inventory, distribution and housekeeping. Tourist hostels are adjacent, not the intended initial market. India-specific priorities include UPI, cash reconciliation, WhatsApp, multilingual staff, local verification and recurring accommodation charges. These priorities are product hypotheses informed by competitor positioning.

| Operational challenge | Customer expectation |
|---|---|
| Fragmented registers and duplicates | One current record, easy import, historical exports |
| Unclear vacancies and transfers | Accurate bed-level availability and future reservations |
| Late or disputed payments | Reminders, receipts, reconciliation, transparent balances |
| Manual supervision | Fast roll calls, authorized leave and return tracking |
| Visitor and safety exceptions | Accountable gate activity and emergency roster |
| Unresolved facility issues | Ticket ownership, deadlines, resident visibility |
| Food wastage and utilities disputes | Meal counts and documented meter readings |
| Staff turnover and poor connectivity | Guided tasks, shift handovers, limited offline workflows |
| Multiple properties | Scoped access and comparable financial reports |

Trends observable in vendor offerings: mobile self-service, digital identity, integrated payments, automated communications, configurable staff roles and cloud management. Their growth rates and market penetration are not established. Validate via 15 design partners and regional operator interviews. Bottom-up market model: eligible operators × reachable share × conversion × annual contract value; collect counts through associations and field research before assigning numbers.

## 3. Detailed competitor analysis

The following inventories cover publicly identified capabilities, not exhaustive proprietary feature lists. UI observations are desk-based; undocumented features and unsupported platforms remain unknown. Vendor testimonials are not independent reviews.

### 3.1 RentOk — India

[R1] https://rentok.com/ — commercial PG, hostel, co-living and flat operators. Vendor reports 15,000+ properties, 300,000+ rooms and 230,000+ tenants; not audited market share. Manager Android app documented; tenant iOS listing in [R2]; complete web/platform parity unknown. Pricing: demo-led, no verified rate card.

Capabilities: bed and vacancy management, UPI/card/bank payments, cash records, rent reminders, receipts, late dues, advance rent, deposits, recurring extras including food/laundry/electricity, identity verification. Prior research also identified agreements, property marketing, complaints, attendance and meals; exact editions require demo confirmation. Mobile-oriented interface is a strength for owners; earlier resident reviews reported KYC loops, payment UI issues, notice/deposit disputes and support ambiguity (historical observations, not independently rechecked individually). Earlier iOS snapshot 3.6/5 (610 ratings), not current verified rating. Adopt payment convenience and India-specific workflows; improve status recovery and resident-visible audit trail.

### 3.2 SpaceBasic — India

[R3] https://www.spacebasic.com/ — SBasic Applications, institutional accommodation and campuses. Android/iOS role-specific app documented; web management parity needs demo. Official demo-led pricing; Software Advice lists ₹20 per active user/year [R4], not a confirmed vendor quotation. Obtain scope, minimum contract and fees.

Capabilities: room allotment, multi-hostel management, role controls, attendance, leaves, parent updates and approvals, fees and reconciliation, maintenance, amenity booking, cafeteria POS, menus, meal bookings and opt-out, smart IDs, ERP compatibility, notifications; visitor logs and check-ins also described in directory. Institutional focus and role-specific UI are strengths. App Store snapshot 2.1/5 from 130 ratings [R5]; directory 5/5 from three reviews [R4], illustrating different populations. Earlier reviews described freezing, logout and parent approval difficulties; individual reports are historical. Adopt warden/parent workflows; improve resilience and approval clarity. Small-PG suitability and configuration cost unknown.

### 3.3 HostelBuddy — India

[R6] https://www.hostelbuddy.in/ — independent and growing operators. Cloud access documented; native apps unknown. Features: renter records, room assignment, rent history, cash/UPI/card/bank tracking, reminders via WhatsApp and advertised automated calls, exit settlement, analytics, manager access and higher-tier custom reports. Pricing: Go ₹849/month (50 renters, one hostel/building); Pro ₹1,399 (500 renters, two hostels); Enterprise ₹2,699 (advertised 1,500+ renters, 5+ hostels); one-month trial advertised. Straightforward pricing and administration; institutional safety depth unknown. Independent complaint evidence insufficient. Adopt exit settlement and tier clarity; improve resident self-service and permission transparency.

### 3.4 My PG Manager — India

[R7] https://mypgmanager.com/ — budget PG, hostel and apartment operators. Web and Android documented; iOS unknown. Flat ₹159/month after 14 days; advertised unlimited properties/beds/tenants, two team logins, additional login ₹29/month, online gateway fee 2.36% advertised. Confirm tax, fair use and notification costs.

Capabilities: bulk/QR onboarding, ID and agreement workflows, deposits/refunds, notices/checkout, rent and partial payments, payment proof approval, receipts, property/floor/bed hierarchy, utilities and extras, expenses, ledger, reports, scoped staff access, salary records, attendance, roll calls, out-passes and gate scan, visitors, menus, complaints, notices, public listings, tenant app, AI assistant and backup. Configurable property modes already exist, so our modes are not unique. Strength: low price and broad coverage. Large-scale reliability, support and guardian/safeguarding depth unknown; independent reviews insufficient. Adopt affordability and import; compete through verified reliability and finance controls, not unsupported superiority claims.

### 3.5 TrackMyPG — India

[R8] https://trackmypg.com/ — private PG operators. Web/self-service portal advertised; native applications unknown. **Conflicting official prices:** homepage ₹699/999/1,499 monthly for 1/3/10 properties; dedicated pricing page shows ₹299/599 for Basic/Pro. Earlier report used homepage prices; obtain written quote before commercial comparison. Seven-day ₹1 trial advertised.

Capabilities: bulk import, unlimited tenants, bed/room pricing, tenant portal, rent tracking, maintenance, notices, short-stay nightly billing, team access and higher-tier analytics, reminder credits. Property-based UI and simple plan structure are attractive; child safety, accounting depth and app reliability unknown. No adequate independent complaint sample. Adopt import and property pricing; improve long-stay supervision and financial traceability.

### 3.6 Stayqa — India

[R9] https://www.stayqa.com/ — PG and co-living operators. Public web dashboard preview; native apps unknown. Starter free (one property/10 beds), Growth ₹999/month (up to 10 properties/100 beds), Enterprise custom or ₹2,499/month equivalent; 14-day trial. Capabilities: beds, bookings, tenant onboarding, KYC/agreement status, document storage, dues, reminders, UPI on Growth, maintenance, advanced reports, portfolio reporting and custom integrations. Action-oriented dashboard is a useful design reference. Independent reviews and actual enterprise reliability not established. Adopt clear exception views; verify advertised support guarantees and improve recovery flows.

### 3.7 StarRez — international

[R10] https://www.starrez.com/ — enterprise student housing. Institutional web portal confirmed by Claremont McKenna College implementation; native app availability and pricing unknown, request quote. Capabilities identified in prior research: applications, room selection, roommate matching, billing, meal plans, residence-life conduct, duty rounds, inspections, packages and events; CMC confirms housing applications, assignments, changes, checkout, billing and SSO. Deep housing lifecycle is a strength; previous Capterra observations reported learning curve, navigation/customization and cloud performance issues, not reverified individually. Earlier snapshot 4.3/5 from three reviews has low evidential weight. Adopt allocation and inspection workflows; reduce configuration burden.

### 3.8 eRezLife — international

[R11] https://erezlife.com/ — university housing and residence life. Web-oriented product; native apps and pricing amounts unknown. Earlier public research identified assignments, conduct, staff duty logs, welfare records, inspections, roommate mediation, appointments and reports. These details need demonstration before procurement. Strong community/welfare positioning; India-specific payments and PG suitability not established. Independent complaint evidence insufficient. Adopt confidential case handling and handovers, with privacy boundaries.

### 3.9 HostelMate — international adjacency

[R12] https://hostelmate.co/ — tourist hostel PMS operated from Dubai; web, iOS and Android advertised. Lite $19/month up to 30 beds; Advanced $45/month unlimited beds; annual equivalents $18/$43. Bed-level reservations, direct booking engine, OTA sync, payments, WhatsApp/email, multi-property, advanced accounting, dynamic rates, permissions/API; directory also describes housekeeping and maintenance. Capterra 5/5 from seven reviews [R12], a small positive sample. Visual inventory and low advertised fee are strengths. Academic and guardian workflows not established. Adopt bed calendar and reservation controls; avoid OTA complexity in initial scope.

### 3.10 Cloudbeds — international adjacency

[R13] https://www.cloudbeds.com/ — hospitality PMS. Prior research identified reservations, inventory, front desk, channels, housekeeping and reporting; quote-based pricing indicated by directory. Full web/mobile parity and detailed edition inventory unknown. Software Advice comparison reports 4.3/5 from 351 reviews [R4]; specific complaint patterns not established in this refresh. Mature lodging ecosystem is useful for workflow reference, not direct institutional equivalence. Adopt reservation and housekeeping concepts; focus on long-stay ledger and academic policies instead.

### 3.11 Additional adjacent review benchmarks

Beds24 (https://beds24.com/) and BananaDesk (https://bananadesk.com/) were included in earlier review comparisons, not studied as direct competitors. Beds24: hospitality distribution/booking orientation; BananaDesk: hostel reservations orientation; official feature inventories, current price, native platforms, UI and complaint samples not verified here. Earlier directory snapshots were 4.7/5 (117) and 4.7/5 (61), respectively; do not treat these as current. HostelMate’s vendor comparison [R14] discusses room/channel and capacity-based fees but is not independent evidence. Obtain official quotes if tourist accommodation enters scope.

## 4. Competitor feature comparison

Legend: **V** documented in reviewed public material, **~** related capability only, **U** unverified, **N** explicitly unavailable, **P1/P2/P3/F** proposed release. No competitor absence has been conclusively established; N is deliberately unused rather than invented. R=RentOk, S=SpaceBasic, H=HostelBuddy, M=My PG Manager, T=TrackMyPG, Q=Stayqa, Z=StarRez, E=eRezLife, HM=HostelMate, C=Cloudbeds, B=Beds24, BD=BananaDesk. Earlier observations marked V remain subject to demo validation.

| Capability | R | S | H | M | T | Q | Z | E | HM | C | B | BD | Ours |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Organization and multi-property setup | V | V | V | V | V | V | V | U | V | U | U | U | P1 |
| Room and bed inventory | V | V | V | V | V | V | V | U | V | V | U | U | P1 |
| Bed allocation and transfer | V | V | V | V | U | U | V | U | V | U | U | U | P1 |
| Resident onboarding and documents | V | U | U | V | U | V | U | U | U | U | U | U | P1 |
| Bulk migration and opening balances | U | U | U | V | V | U | U | U | U | U | U | U | P1 |
| Check-in and resident history | U | V | U | U | U | U | V | U | V | U | U | U | P1 |
| Recurring billing and invoices | V | V | V | V | U | U | U | U | V | U | U | U | P1 |
| Payments and receipts | V | V | V | V | U | V | U | U | V | U | U | U | P1 |
| Reconciliation and resident ledger | V | V | U | V | U | U | U | U | U | U | U | U | P1 |
| Notice, checkout and deposit settlement | V | U | V | V | U | U | U | U | U | U | U | U | P1 |
| Expenses and basic finance reports | U | U | U | V | U | U | U | U | U | U | U | U | P1 |
| Maintenance and complaints | U | V | U | V | V | V | U | U | V | U | U | U | P1 |
| Announcements and reminders | V | V | V | V | V | V | U | U | V | U | U | U | P1 |
| Staff and task access | U | V | V | V | V | U | U | U | V | U | U | U | P1 |
| Resident portal and documents | V | V | U | V | V | U | V | U | U | U | U | U | P1 |
| Operational dashboard and reporting | V | U | V | V | V | V | V | U | V | V | U | U | P1 |
| Platform subscriptions and support | U | U | U | U | U | U | U | U | U | U | U | U | P1 |
| Attendance and roll calls | V | V | U | V | U | U | U | U | U | U | U | U | P2 |
| Leave and gate passes | U | V | U | V | U | U | U | U | U | U | U | U | P2 |
| Visitors and gate desk | U | V | U | V | U | U | U | U | U | U | U | U | P2 |
| Emergency and safeguarding | U | U | U | U | U | U | V | V | U | U | U | U | P2 |
| Parent and guardian portal | U | V | U | U | U | U | U | U | U | U | U | U | P2 |
| Mess and meal management | V | V | U | V | U | U | V | U | U | U | U | U | P2 |
| Utilities and extra charges | V | U | U | V | U | U | U | U | U | U | U | U | P2 |
| Assets and inventory | U | U | U | U | U | U | U | U | U | U | U | U | P2 |
| Housekeeping and laundry | U | U | U | U | U | U | U | U | V | V | U | U | P2 |
| Room inspections and handover | U | U | U | U | U | U | V | V | U | U | U | U | P2 |
| Staff schedules and handover | U | U | U | V | U | U | V | V | U | U | U | U | P2 |
| Health and welfare records | U | U | U | U | U | U | V | V | U | U | U | U | P2 |
| Admissions and academic sessions | U | U | U | U | U | U | V | V | U | U | U | U | P2 |
| Vacancy enquiries and property profiles | V | U | U | V | U | V | U | U | V | U | U | U | P2 |
| Advanced finance and approvals | U | U | U | V | U | U | U | U | V | U | U | U | P2 |
| Offline essential operations | U | U | U | U | U | U | U | U | U | U | U | U | P2 |
| Mobile applications and localization | V | V | U | V | U | U | U | U | V | U | U | U | P2 |
| Integrations and API | U | V | U | V | U | U | U | U | V | U | U | U | P2 |
| Advanced analytics and automation | U | U | U | U | U | U | V | U | V | U | U | U | P3 |
| Enterprise controls | U | U | U | U | U | V | V | U | U | U | U | U | P3 |
| Community and amenity services | U | V | U | U | U | U | V | V | U | U | U | U | P3 |
| Marketplace and external listings | V | U | U | V | U | U | U | U | V | V | U | U | F |
| Hardware and kitchen expansion | U | V | U | U | U | U | U | U | U | U | U | U | F |
| Optional AI summaries and forecasting | U | U | U | V | U | U | U | U | U | U | U | U | F |

## 5. Market gap analysis

Review-informed issues: onboarding loops, payment/notice disputes, unclear support, app stability, parent approvals and enterprise learning curve. These are individual reported experiences, not prevalence estimates. Hypotheses: offline staff tasks, simpler migration, transparent pricing, multilingual interfaces and confidential welfare workflows may be underserved. My PG Manager already advertises configurable modes and low-cost broad coverage; do not claim exclusivity. Validate each gap through demonstrations and interviews.

## 6. Proposed product overview

Positioning: one accommodation operations and resident experience platform, with PG, private hostel, college, school and enterprise configurations. Common core covers occupancy, finance, maintenance and communication. Optional modules cover institutional safety, meals and welfare. Value proposition: reduce duplicate work and uncertainty while giving residents traceable records. Non-goals: full ERP, payroll, social network, tourist OTA system, mandatory biometrics, continuous GPS, blockchain and custom hardware at launch.

## 7. User roles and permissions

All privileges require organization/property scope, explicit action permission and record-level authorization. A user may hold multiple roles; active context is visible. Deny by default. Owner status does not automatically authorize health or safeguarding records.

| Role | Dashboard and responsibilities | Permissions and limits |
|---|---|---|
| Platform Super Admin | Organizations, plans, system health, support | Platform metadata; tenant data only with authorized time-limited support access |
| Hostel Owner | Occupancy, collections, costs, portfolio | Manage property, staff and approved finance; no automatic clinical access |
| Institution Administrator | Campus admissions, safety and finance summaries | Campus scope, policies and delegated permissions |
| Hostel Administrator | Arrivals, beds, residents, tasks | Manage assigned property, allocation and operations; finance by grant |
| Warden | Roll calls, leave, overdue returns, incidents | Assigned residents, supervised attendance and leave; no unrestricted finance |
| Accountant | Invoices, dues, settlements | Record/reconcile payments; refund approval separate where required |
| Security Staff | Gate passes, visitors, expected arrivals | Minimum identity and pass status; no rent or medical records |
| Mess Staff | Menu, meal counts and dietary instructions | Meal operations; minimum necessary allergy information only |
| Maintenance Staff | Assigned repairs and deadlines | Update own assignments; no resident documents |
| Housekeeping Staff | Cleaning and turnover tasks | Assigned rooms, checklist and completion |
| Admissions Officer | Applications, offers, waitlists | Admission scope; no unrelated medical or payment details |
| Medical/Safeguarding Officer | Authorized incidents and emergency details | Restricted cases and audited access |
| Resident/Student | Own room, ledger, notices, complaints and leave | Own records and authorized requests only |
| Parent/Guardian | Linked child, approvals, fees and notices | Verified relationship and policy-specific access; no automatic adult access |
| Support Operator | Support case queue | Time-limited, audited grants; no unrestricted impersonation |

Permission tests must include cross-property denial, revoked staff sessions, guardian revocation, concurrent roles and unauthorized export. Refund, discount and ledger corrections require explicit permissions and configurable maker-checker thresholds.

## 8. Comprehensive feature requirements

Every numbered capability is a proposed requirement, not approved scope. P1 is commercial MVP, P2 advanced operations, P3 expansion, F future. Institutional safety controls in P2 become launch blockers if management chooses an institutional-first release. Complexity L/M/H = low/medium/high relative effort, not a time estimate. Competitor references use section 4 codes; unknown means no documented evidence, not absence. Each capability groups related subfeatures into one testable delivery unit; individual screen-level stories should be refined after approval.

### FR-01 — Organization and multi-property setup

**Priority:** Phase 1 | **Complexity:** M | **Users:** Owner/admin  
**Problem / business value:** Fragmented properties. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Create organizations, properties, buildings, blocks, floors; configure timezone, policies, modes, amenities and staff scopes.

**Expected workflow:** Authorized owner/admin initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Archive rather than delete active properties; preserve history; one organization cannot access another.

**Acceptance criteria:** Create two properties and demonstrate scoped access and portfolio totals. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R S H M T Q Z HM. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-02 — Room and bed inventory

**Priority:** Phase 1 | **Complexity:** M | **Users:** Admin/owner  
**Problem / business value:** Unknown vacancy. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Create room types, capacities, bed identifiers, rates and accessible amenities; show occupied, vacant, reserved, cleaning and repair states.

**Expected workflow:** Authorized admin/owner initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Unique identifiers per property; blocked beds cannot be allocated; distinguish physical capacity and sellable beds.

**Acceptance criteria:** Occupancy totals reconcile with bed records; blocked bed allocation rejected. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R S H M T Q Z HM C. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-03 — Bed allocation and transfer

**Priority:** Phase 1 | **Complexity:** H | **Users:** Admin/warden  
**Problem / business value:** Double allocation and lost history. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Reserve bed, assign resident, transfer with effective date, reason, price change and history.

**Expected workflow:** Authorized admin/warden initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Prevent overlapping active stays atomically; expire holds; close old allocation only when new one succeeds.

**Acceptance criteria:** Concurrent assignment permits one winner; transfer preserves past billing. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R S H M Z HM. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-04 — Resident onboarding and documents

**Priority:** Phase 1 | **Complexity:** M | **Users:** Admin/resident  
**Problem / business value:** Repeated manual entry and KYC loops. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Create profile, contacts, emergency contact, identity document, agreement, verification status and resumable invitation.

**Expected workflow:** Authorized admin/resident initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Minimize identity data; duplicate review; verification failure permits retry; no mandatory Aadhaar without lawful basis.

**Acceptance criteria:** Interrupted onboarding resumes without duplicates; unauthorized file access denied. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R M Q. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-05 — Bulk migration and opening balances

**Priority:** Phase 1 | **Complexity:** H | **Users:** Admin/accountant  
**Problem / business value:** Spreadsheet lock-in. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** CSV/Excel templates, mapping, preview, validation, duplicate resolution, import report and balance confirmation.

**Expected workflow:** Authorized admin/accountant initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Dry run writes nothing; repeat batch idempotent; opening balance provenance required.

**Acceptance criteria:** Invalid rows isolated; imported totals match approved source; retry avoids duplicates. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** M T. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-06 — Check-in and resident history

**Priority:** Phase 1 | **Complexity:** M | **Users:** Admin/resident  
**Problem / business value:** Unclear start of occupancy. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Confirm arrival, rules acknowledgement, keys issued, assigned bed and effective billing start; retain stay timeline.

**Expected workflow:** Authorized admin/resident initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Reservation is not actual occupancy; cancellation releases hold; no backdating without authorization.

**Acceptance criteria:** Check-in updates occupancy and billing once; cancelled arrival remains auditable. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** S Z HM. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-07 — Recurring billing and invoices

**Priority:** Phase 1 | **Complexity:** H | **Users:** Accountant/owner  
**Problem / business value:** Manual fee calculation. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Configure monthly, quarterly, annual and semester cycles; generate rent, fees, extras, discounts, concessions, late fees and prorations; issue PDF invoices.

**Expected workflow:** Authorized accountant/owner initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Currency rounding policy; effective dates; unique invoice per cycle; issued invoice corrections via adjustments.

**Acceptance criteria:** Rerunning cycle creates no duplicates; mid-month transfer and discount totals reconcile. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R S H M HM. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-08 — Payments and receipts

**Priority:** Phase 1 | **Complexity:** H | **Users:** Resident/accountant  
**Problem / business value:** Unrecorded or duplicate payments. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Online UPI/card/bank via provider; offline cash/transfer; partial and advance payments; receipt history and proof review.

**Expected workflow:** Authorized resident/accountant initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Provider confirmation not client screenshot establishes online success; pending/failed/reversed states; no full card storage.

**Acceptance criteria:** Duplicate callbacks create one payment; partial payment leaves correct dues; receipt downloadable. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R S H M Q HM. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-09 — Reconciliation and resident ledger

**Priority:** Phase 1 | **Complexity:** H | **Users:** Accountant/resident  
**Problem / business value:** Disputed balances. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Match provider settlements and invoice allocations; list unmatched entries; visible charges, credits, deductions, receipts and adjustments.

**Expected workflow:** Authorized accountant/resident initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Append corrections; separate deposit liability; restrict overrides; reconcile gross/net fees.

**Acceptance criteria:** Unmatched money flagged; ledger agrees with invoices and receipts; historical revisions visible. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R S M. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-10 — Notice, checkout and deposit settlement

**Priority:** Phase 1 | **Complexity:** H | **Users:** Resident/admin/accountant  
**Problem / business value:** Refund disputes. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Timestamp notice, calculate departure date, inspect room, itemize deductions, request approval, record refund and release bed.

**Expected workflow:** Authorized resident/admin/accountant initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Preserve original notice; policy-based notice period; dispute route; refund cannot exceed refundable balance; physical exit controls occupancy.

**Acceptance criteria:** Sample deposit 10000 minus 2000 authorized deductions yields 8000 refundable; duplicate refund prevented. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R H M. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-11 — Expenses and basic finance reports

**Priority:** Phase 1 | **Complexity:** M | **Users:** Owner/accountant  
**Problem / business value:** No cash-flow visibility. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Record expense category, vendor, receipt and property; report collections, dues, deposits, income and expenses.

**Expected workflow:** Authorized owner/accountant initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Do not count deposits as revenue; distinguish cash and accrual views; permission-controlled adjustments.

**Acceptance criteria:** Reports reconcile to underlying transactions and export with filters. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** M. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-12 — Maintenance and complaints

**Priority:** Phase 1 | **Complexity:** M | **Users:** Resident/admin/maintenance  
**Problem / business value:** Unresolved repairs. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Submit category, description/photo, assign, prioritize, update status, close or reopen; show responsible team.

**Expected workflow:** Authorized resident/admin/maintenance initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Emergency issues route immediately; restrict attachments; closure history immutable.

**Acceptance criteria:** Resident sees assignment and resolution; reopened case preserves timeline. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** S M T Q HM. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-13 — Announcements and reminders

**Priority:** Phase 1 | **Complexity:** M | **Users:** Admin/resident  
**Problem / business value:** Missed communication. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Target property/role, schedule dues reminders, in-app/email/WhatsApp notices and delivery status.

**Expected workflow:** Authorized admin/resident initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Consent and preference handling; retry deduplication; no confidential data in push previews.

**Acceptance criteria:** One scheduled reminder per intended event; delivery failure visible. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R S H M T Q HM. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-14 — Staff and task access

**Priority:** Phase 1 | **Complexity:** M | **Users:** Owner/admin/staff  
**Problem / business value:** Shared accounts and unclear responsibility. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Invite individual staff, assign roles/properties, assign tasks, revoke access and view activity.

**Expected workflow:** Authorized owner/admin/staff initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Least privilege; no shared logins; revocation invalidates active access.

**Acceptance criteria:** Maintenance staff see assigned work, not financial or identity records. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** S H M T HM. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-15 — Resident portal and documents

**Priority:** Phase 1 | **Complexity:** M | **Users:** Resident  
**Problem / business value:** Dependence on office for basic information. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Responsive home, room details, payments, dues, complaints, notices, agreements, receipts and support contacts.

**Expected workflow:** Authorized resident initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Own records only; post-checkout restricted document access for configured retention.

**Acceptance criteria:** Resident completes payment and complaint without staff intervention; other resident data denied. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R S M T Z. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-16 — Operational dashboard and reporting

**Priority:** Phase 1 | **Complexity:** M | **Users:** Owner/admin  
**Problem / business value:** Too many screens. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Show occupancy, available sellable beds, arrivals, departures, overdue dues, open tickets; filters and CSV/Excel/PDF exports.

**Expected workflow:** Authorized owner/admin initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Metric definitions consistent; role scoped; sample data clearly marked.

**Acceptance criteria:** Dashboard counts match detail lists and exports; maintenance beds excluded from sellable vacancy. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R H M T Q Z HM C. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-17 — Platform subscriptions and support

**Priority:** Phase 1 | **Complexity:** H | **Users:** Platform admin/owner  
**Problem / business value:** Uncontrolled SaaS access. Reduces associated manual effort, risk or service friction; critical to commercial pilot.

**Functional requirements:** Plans, trials, quotas, entitlement checks, subscription status, renewal, support cases, export and account closure.

**Expected workflow:** Authorized platform admin/owner initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Grace period and read-only export on nonpayment; no safety or resident record hostage; audited limited support access.

**Acceptance criteria:** Plan changes enforce limits consistently; organization export remains available under policy. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** Unverified across benchmark set. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-18 — Attendance and roll calls

**Priority:** Phase 2 | **Complexity:** M | **Users:** Warden  
**Problem / business value:** Manual supervision. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Room/floor roster, morning/evening sessions, present/absent/leave states, correction reason, missing resident alert.

**Expected workflow:** Authorized warden initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Approved leave is not unexplained absence; no punitive automation; session timezone fixed.

**Acceptance criteria:** Approved-away resident excluded from missing list; corrections audited. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R S M. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-19 — Leave and gate passes

**Priority:** Phase 2 | **Complexity:** H | **Users:** Resident/warden/guardian/security  
**Problem / business value:** Unclear exit authorization. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Apply with destination and return time; configurable approval chain, rejection reason, expiry, revocation and QR pass; record actual exit/return and extensions.

**Expected workflow:** Authorized resident/warden/guardian/security initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Guardian only where authorized; expired/revoked pass rejected; policy-based escalation; emergency override logged.

**Acceptance criteria:** Approved pass is single-use for exit and properly closes on return; overdue alert generated. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** S M. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-20 — Visitors and gate desk

**Priority:** Phase 2 | **Complexity:** M | **Users:** Security/resident  
**Problem / business value:** Untracked visitors. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Invite/register visitor, verify minimum identity, approve, record entry and exit, show expected visitors.

**Expected workflow:** Authorized security/resident initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** No unnecessary ID copies; retention limits; deny expired entry; restrict security view.

**Acceptance criteria:** Open visitor list shows only unclosed visits; entry denial and exit logged. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** S M. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-21 — Emergency and safeguarding

**Priority:** Phase 2 | **Complexity:** H | **Users:** Warden/security/safeguarding officer  
**Problem / business value:** Slow incident response. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Emergency roster, contacts, incident reports, escalation, confidential concerns, bullying/harassment reporting, drill and evacuation records.

**Expected workflow:** Authorized warden/security/safeguarding officer initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Manual accountability; not a replacement for emergency services; restricted cases; no automatic discipline.

**Acceptance criteria:** Authorized roster available; sensitive case hidden from ordinary staff; escalation acknowledged. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** E Z. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-22 — Parent and guardian portal

**Priority:** Phase 2 | **Complexity:** H | **Users:** Guardian/warden/student  
**Problem / business value:** Unclear approval and fee visibility. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Verified links, multiple children, attendance, fee payment, leave approval, notice and emergency updates.

**Expected workflow:** Authorized guardian/warden/student initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** No default adult access; revoke links; separate guardian authority from emergency contact.

**Acceptance criteria:** Guardian sees only linked permitted records; revoked guardian cannot approve. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** S. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-23 — Mess and meal management

**Priority:** Phase 2 | **Complexity:** M | **Users:** Mess staff/resident  
**Problem / business value:** Food waste and manual charges. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Menus, meal periods, subscription, opt-in/out, guest meals, attendance, counts, fees, feedback and allergy instructions.

**Expected workflow:** Authorized mess staff/resident initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Cutoff times; late changes logged; allergy flags restricted to necessary instructions.

**Acceptance criteria:** Actual and planned counts reconcile; meal charge follows subscription rules. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** S M R Z. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-24 — Utilities and extra charges

**Priority:** Phase 2 | **Complexity:** M | **Users:** Accountant/admin/resident  
**Problem / business value:** Electricity disputes. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Meter reading with photo, rate and period, shared split, laundry/water/food charges and review.

**Expected workflow:** Authorized accountant/admin/resident initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Reject negative reading unless documented reset; vacancy and partial stay split rules; no duplicate charge.

**Acceptance criteria:** Meter reset and shared billing examples reconcile; resident sees calculation. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R M. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-25 — Assets and inventory

**Priority:** Phase 2 | **Complexity:** M | **Users:** Admin/maintenance  
**Problem / business value:** Lost assets and repair costs. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Asset tags, room assignment, stock receipts/issues, condition, service schedule, movement and repair expense.

**Expected workflow:** Authorized admin/maintenance initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** No negative stock without correction; retired assets retain history.

**Acceptance criteria:** Asset transfer updates location and records custodian; low stock visible. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** Unverified across benchmark set. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-26 — Housekeeping and laundry

**Priority:** Phase 2 | **Complexity:** M | **Users:** Housekeeping/admin/resident  
**Problem / business value:** Untracked cleaning and laundry. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Room cleaning schedule, checklist, vacancy turnaround, laundry requests and service charges.

**Expected workflow:** Authorized housekeeping/admin/resident initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Do not mark bed sellable before required cleaning; avoid intrusive room access; log lost items.

**Acceptance criteria:** Checkout produces cleaning task; completion releases eligible bed; charge appears once. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** HM C. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-27 — Room inspections and handover

**Priority:** Phase 2 | **Complexity:** M | **Users:** Admin/warden/resident  
**Problem / business value:** Damage disputes. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Move-in/out checklist, condition photos, resident acknowledgement and dispute path.

**Expected workflow:** Authorized admin/warden/resident initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Consent and restricted photos; compare baseline; no automatic deductions without approval.

**Acceptance criteria:** Inspection evidence linked to settlement; disputed item flagged. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** Z E. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-28 — Staff schedules and handover

**Priority:** Phase 2 | **Complexity:** M | **Users:** Admin/warden/staff  
**Problem / business value:** Shift discontinuity. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Duty roster, staff attendance, task handover, leave, unresolved issue acknowledgement.

**Expected workflow:** Authorized admin/warden/staff initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** No overlapping duty unless allowed; sensitive notes restricted; payroll not built.

**Acceptance criteria:** Next shift receives open tasks and acknowledges; duty changes audited. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** M E Z. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-29 — Health and welfare records

**Priority:** Phase 2 | **Complexity:** H | **Users:** Medical/safeguarding officer  
**Problem / business value:** Sensitive health information scattered. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Emergency instructions, allergies, restricted incident notes, contact escalation and authorized updates.

**Expected workflow:** Authorized medical/safeguarding officer initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Need-to-know access; no diagnosis automation; consent/legal basis and retention; separate audit.

**Acceptance criteria:** Ordinary staff cannot read clinical notes; authorized emergency access audited. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** E Z. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-30 — Admissions and academic sessions

**Priority:** Phase 2 | **Complexity:** H | **Users:** Institution admin/student  
**Problem / business value:** Seasonal allocation complexity. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Application, eligibility, waitlist, offer acceptance, semester/year renewal, fee schedule and room preferences.

**Expected workflow:** Authorized institution admin/student initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Transparent criteria; expiry releases offer; avoid discriminatory automation.

**Acceptance criteria:** Accepted offer produces one reservation; renewals retain history. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** Z E. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-31 — Vacancy enquiries and property profiles

**Priority:** Phase 2 | **Complexity:** M | **Users:** Owner/prospect  
**Problem / business value:** Missed leads. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Shareable property page, availability, photos, enquiry pipeline, visits, lead conversion and reservation deposit.

**Expected workflow:** Authorized owner/prospect initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Public data excludes residents; availability not guaranteed until hold; consent for marketing.

**Acceptance criteria:** Lead converts to resident without duplicate entry; occupied bed not advertised as vacant. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R M Q HM. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-32 — Advanced finance and approvals

**Priority:** Phase 2 | **Complexity:** H | **Users:** Owner/accountant  
**Problem / business value:** Refund and concession fraud. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Maker-checker approvals, installment plans, vendor payments, property profitability, accounting export.

**Expected workflow:** Authorized owner/accountant initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Approver cannot approve own restricted transaction; reversals auditable.

**Acceptance criteria:** Approval policy enforced on refund and discount; property reports reconcile. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** M HM. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-33 — Offline essential operations

**Priority:** Phase 2 | **Complexity:** H | **Users:** Warden/security  
**Problem / business value:** Connectivity outages. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Encrypted scoped roster cache, queued attendance/gate events, clear sync and conflict resolution.

**Expected workflow:** Authorized warden/security initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Device authorization, cache expiry, no stale pass authorization; emergency manual fallback.

**Acceptance criteria:** Offline events sync once after reconnect; conflicts visible; revoked device cannot refresh. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** Unverified across benchmark set. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-34 — Mobile applications and localization

**Priority:** Phase 2 | **Complexity:** H | **Users:** All roles  
**Problem / business value:** Poor phone usability. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Android/iOS role-aware apps after responsive MVP; push, accessible controls, English/Hindi and validated regional languages.

**Expected workflow:** Authorized all roles initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** No sensitive push content; session revocation; parity for critical tasks.

**Acceptance criteria:** Core journeys pass on supported devices and languages; accessibility checks pass. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R S M HM. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-35 — Integrations and API

**Priority:** Phase 2 | **Complexity:** H | **Users:** Admin/IT  
**Problem / business value:** Duplicated institutional records. Reduces associated manual effort, risk or service friction; expands operational coverage.

**Functional requirements:** Accounting/ERP sync, authorized e-sign and DigiLocker where eligible, public scoped API/webhooks.

**Expected workflow:** Authorized admin/it initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Contracts, consent, idempotency, retry and failure log; external ID mapping.

**Acceptance criteria:** Failed sync can retry without duplicating residents or payments. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** S M HM. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-36 — Advanced analytics and automation

**Priority:** Phase 3 | **Complexity:** M | **Users:** Owner/admin  
**Problem / business value:** Reactive operations. Reduces associated manual effort, risk or service friction; conditional expansion value.

**Functional requirements:** Upcoming vacancy forecast, property comparisons, meal demand, SLA escalation, renewals and exception rules.

**Expected workflow:** Authorized owner/admin initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Deterministic rules and known data; missing values unknown; no arbitrary resident scoring.

**Acceptance criteria:** Forecast exposes inputs; threshold event produces one alert; comparisons normalize capacity. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** Z HM. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-37 — Enterprise controls

**Priority:** Phase 3 | **Complexity:** H | **Users:** Institution IT/owner  
**Problem / business value:** Large deployment governance. Reduces associated manual effort, risk or service friction; conditional expansion value.

**Functional requirements:** Campus hierarchy, configurable report builder, SSO, branding, setup templates and contractual support.

**Expected workflow:** Authorized institution it/owner initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Scoped identity mapping; custom reports cannot bypass permissions.

**Acceptance criteria:** SSO revocation works; portfolio and campus report access tested. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** Z Q. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-38 — Community and amenity services

**Priority:** Phase 3 | **Complexity:** M | **Users:** Resident/warden  
**Problem / business value:** Shared facilities conflict. Reduces associated manual effort, risk or service friction; conditional expansion value.

**Functional requirements:** Amenity reservations, resident feedback, surveys, events, appointments, roommate mediation and optional preference matching.

**Expected workflow:** Authorized resident/warden initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Opt-in; avoid protected attribute matching; prevent overlapping reservation.

**Acceptance criteria:** Booking conflict prevented; preferences private; no automatic punitive decisions. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** S Z E. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-39 — Marketplace and external listings

**Priority:** Future | **Complexity:** H | **Users:** Owner/prospect  
**Problem / business value:** Limited discovery. Reduces associated manual effort, risk or service friction; conditional expansion value.

**Functional requirements:** Public discovery, booking referrals, optional listing integrations and property website.

**Expected workflow:** Authorized owner/prospect initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Verified listing, truthful vacancies, explicit fees, dispute and moderation process.

**Acceptance criteria:** No publication without approval; booking inventory synchronized. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** R M HM C. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-40 — Hardware and kitchen expansion

**Priority:** Future | **Complexity:** H | **Users:** Security/mess/admin  
**Problem / business value:** Manual access and procurement. Reduces associated manual effort, risk or service friction; conditional expansion value.

**Functional requirements:** Optional RFID/smart locks, kitchen ingredient stock, procurement, waste reports, payroll integration and recurring payment mandates.

**Expected workflow:** Authorized security/mess/admin initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Manual fallback, authorized vendors, privacy assessment and opt-in payment mandates.

**Acceptance criteria:** Hardware outage does not block safe exit; stock and mandates reconcile. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** S. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

### FR-41 — Optional AI summaries and forecasting

**Priority:** Future | **Complexity:** H | **Users:** Owner/admin  
**Problem / business value:** Large reporting workload. Reduces associated manual effort, risk or service friction; conditional expansion value.

**Functional requirements:** Evaluate summarized operational reports only after reliable deterministic analytics.

**Expected workflow:** Authorized owner/admin initiates or reviews the record → system validates scope and required inputs → responsible user confirms or approves where required → status/history updates → relevant users receive permitted notification or report.

**Rules and edge cases:** Human review; no sensitive data sent without lawful authorization; no fabricated values.

**Acceptance criteria:** Summary traceable to underlying records; feature disabled by default. Negative permission and retry tests pass; important changes are auditable.

**Competitor availability:** M. Other products: unknown unless section 4 states otherwise.

**Improvement target:** Deliver the above acceptance criteria with clear status, actionable error recovery and minimal duplicate entry; validate comparative advantage through task-based demos rather than claim exclusivity.

## 9. End-to-end user journeys

The following workflows define normal paths, responsibilities and exceptions. All state changes must be timestamped and scoped.

| Journey | Sequence | Exceptions / completion criteria |
|---|---|---|
| Organization setup | Owner registers → chooses accommodation mode → creates hierarchy → configures rates/policies → imports residents/balances → invites staff → connects providers → reviews activation | Invalid imports remain staged; activation requires verified ownership/contact and reconciled opening balances |
| Admission | Prospect applies or admin registers → checks eligibility and availability → hold → document review → agreement/deposit → assign → check-in → invite resident | Expired hold releases bed; failed KYC/payment resumes; reject with reason; verify actual arrival |
| Allocation | Select eligible resident → filter sellable beds → reserve → confirm price/date → allocate | Atomic concurrency control; incompatible capacity/policy rejected; cancellation releases hold |
| Monthly fees | Generate cycle → review invoice → notify → online or offline payment → reconcile → receipt → overdue follow-up | Partial payments, prepayments, pending callbacks, reversals and waived fees handled without duplicate postings |
| Daily operations | Warden opens shift → views roster → marks attendance → reviews absences and approved leave → escalates exceptions → assigns tasks → handover | Offline queue visibly pending; missing resident remains unresolved until verified; escalation is human-led |
| Leave | Student requests → guardian if required → warden approves → pass issued → security verifies → exit logged → return logged → close | Reject/extend/revoke with reason; overdue alert; expired pass cannot authorize entry/exit; emergency fallback documented |
| Visitor | Invite or walk-in → collect minimum details → approval → gate entry → exit → close | Denied entry logged; overdue visitor flagged; no unrestricted ID disclosure |
| Complaint | Resident submits → admin triages → assigns → staff repairs → completion evidence → resident confirms or reopens → escalation/closure | Emergency escalation immediate; no silent deletion; resolution timestamp and responsible team visible |
| Transfer | Resident/admin requests → review eligibility and destination → reserve target → approve effective date → atomically close old allocation/open new → prorate → inspect old bed | Failed transfer preserves old assignment; maintenance bed blocked; no duplicate charges |
| Checkout | Notice → acknowledgement → schedule exit → inspect → compute dues/deductions → dispute review → approve → confirm physical exit → refund → clean/release bed | Deposit separate from income; disputed deductions not silently finalized; refund retry safe; former resident retains authorized documents |

```mermaid
flowchart TD
 A[Application or registration] --> B[Reserve available bed]
 B --> C[Verify documents and agreement]
 C --> D{Payment and approval complete?}
 D -->|No| E[Resume incomplete steps]
 E --> C
 D -->|Yes| F[Check in and activate portal]
 F --> G[Billing and daily operations]
 G --> H[Notice and inspection]
 H --> I[Settlement and review]
 I --> J[Physical exit and refund]
 J --> K[Cleaning and bed release]
```

```mermaid
flowchart TD
 A[Leave request] --> B[Guardian approval if required]
 B --> C{Warden approval?}
 C -->|No| D[Notify with reason]
 C -->|Yes| E[Issue expiring pass]
 E --> F[Verify and log exit]
 F --> G{Returned on time?}
 G -->|No| H[Escalate to responsible warden]
 H --> I[Verify actual return]
 G -->|Yes| I
 I --> J[Close leave]
```

## 10. Product differentiation and innovation

| Proposal | Practical advantage | Validation / release |
|---|---|---|
| Transparent resident ledger and settlement | Reduces uncertainty and disputes | Reconcile every pilot invoice/refund; P1 |
| Daily command center | Fewer screens and clearer priorities | Measure operator task completion; P1 |
| Configurable modes | Avoid overwhelming small operators | Compare onboarding by segment; P1 foundation |
| Guided spreadsheet migration | Reduces switching friction | Import real anonymized registers; P1 |
| Resident support accountability | Clear ownership and escalation | Measure resolution and reopen rate; P1/P2 |
| Offline wardens and gate desk | Reliable capture during outages | Simulated disconnect and conflicts; P2 |
| Photographic room/meter handover | Evidence for fair charges | Evaluate dispute frequency; P2 |
| Rule-based exceptions | No paid AI required for reminders, overdue return, dues, maintenance SLA, renewal and vacancy alerts | Test deduplication and explainability; P1–P3 |
| Regional languages | Staff accessibility | Test with nontechnical users; P2 |
| Meal count forecasting | Reduce preparation waste using bookings | Compare planned/actual consumption; P3 |
| Portfolio benchmarking | Normalize occupancy and costs by actual capacity | Validate consistent definitions; P3 |
| Preference matching, marketplace, hardware | Conditional value after adoption | Separate discovery and demand gates; P3/F |

None of these is proven exclusive. Competitive superiority requires measured outcomes rather than marketing claims. Avoid continuous surveillance and automated punitive scoring.

## 11. UI/UX requirements

Management web: Overview, Properties, Rooms & Beds, Residents, Finance, Admissions, Maintenance, Staff, Reports, Settings. Resident mobile: Home, My Room, Payments, Complaints, Leave, Mess, Notices, Documents, Profile. Warden: Today, Residents, Attendance, Leave, Gate, Incidents, Tasks. Guardian: Overview, Children, Approvals, Payments, Notices, Contact. Gate staff: Verify pass, Visitors, Open exits, Emergency roster. Show only enabled modules and authorized data.

- Responsive web and mobile web first; native Android/iOS after core validation. Shared design system, consistent typography, spacing, semantic colors, light/dark preference and professional visual hierarchy.
- Occupancy board distinguishes vacant, occupied, reserved, cleaning and maintenance by labels as well as color. Separate physical capacity from sellable capacity. Drill down from counts to records.
- Command center explicitly prioritizes overdue dues, arrivals, departures, safety exceptions and maintenance. Avoid unnecessary charts; display last refresh and data scope.
- Global search by authorized resident/room/payment; bulk actions with review and confirmation; progressive disclosure for complex settings.
- Accessible keyboard navigation, screen-reader labels, focus indicators, contrast and touch targets; target WCAG 2.2 AA. Test at 320px and common mobile/desktop widths.
- Preserve form inputs after failures; readable errors and retry; no duplicate submissions; loading/empty/offline states; useful support contact.
- Plain language, translated critical flows, locale-aware dates and INR formatting; avoid relying on icons alone. Test with actual wardens, guards, accountants and residents.

Acceptance: representative users complete registration, allocation, payment, complaint and applicable gate tasks without facilitator assistance; document failures and fix before general release.

## 12. Business model and monetization

Recommendation: B2B subscription, free resident/guardian access; transparent provider fees and notification allowances. Test willingness to pay and support costs before approving any plan.

| Proposed plan | Monthly price hypothesis | Capacity / scope |
|---|---:|---|
| Free | ₹0 | 10 beds, one property; core records, basic rent tracking |
| Starter | ₹399 | 50 beds, one property; billing, portal, payments, maintenance |
| Professional | ₹999 | 200 beds, three properties; staff, utility billing, reporting |
| Business | ₹2,499 | 750 beds, ten properties; portfolio reports, approvals, priority support |
| Institutional/enterprise | Quote | Per-bed or active-resident agreement, guardian/safety modules, integration, training and SLA |

All amounts are unapproved and exclude any applicable taxes and separately disclosed third-party charges. A low-cost competitor advertises ₹159/month; do not assume proposed prices will convert. Core security, export, resident records and essential safety must not be paywalled. Annual discount hypothesis 15–20%; compare a 14-day trial with one full billing-cycle assisted pilot. No surprise auto-renewal.

| Model | Benefits | Risks / example (hypothetical) |
|---|---|---|
| Per licensed bed | Predictable capacity-based contract | Empty beds still cost; 200 × ₹5 = ₹1,000/month |
| Per active resident | Aligns fee to usage | Seasonal billing and active definition; 160 × ₹5 = ₹800/month |
| Per hostel | Simple for owner | Large property can create disproportionate support costs; 3 × ₹399 = ₹1,197/month |
| Capacity tiers | Predictable and scalable | Threshold cliffs; 200 beds on ₹999 tier |
| Enterprise contract | Supports onboarding, integrations, SLA | Procurement/custom scope risk; quote only |

Revenue options: annual subscriptions, optional migration/training, notification credits, integrations, white-label plans and eventual marketplace referrals/hardware partnerships. Avoid resident data sales and intrusive advertising. Payment provider fees must be disclosed, and holding customer funds is outside initial scope.

Illustrative scenario: 600 Starter + 300 Professional + 100 Business + 10 enterprise at ₹10,000/month = ₹889,000 MRR and ₹10,668,000 ARR (1,010 customers). This is arithmetic, not a forecast or profit; excludes churn, discount, tax, providers, salaries and support. Track gross margin, CAC, payback and support cost per property before scaling acquisition.

Acquisition: local owner associations, direct demos, regional field pilots, referrals, SEO landing pages, free receipt/occupancy templates and ERP partnerships. Retention: guided import, first successful billing cycle, responsive support, quarterly review, clear renewal and export. Institutional sales should follow safety readiness and written procurement requirements.

## 13. Non-functional requirements

| Domain | Proposed requirement and acceptance |
|---|---|
| Performance | p95 common read/dashboard response under 2 seconds on defined pilot workload/network; bulk imports asynchronous with progress; test 20, 200 and 20,000-bed organizations |
| Scalability | Support portfolio filtering, pagination and background billing/messages; benchmark concurrent allocations and peak invoice generation before expansion; avoid premature microservices |
| Availability | 99.9% monthly service target, measured externally; define exclusions and published incident status; graceful provider outages |
| Reliability | Idempotent payments, billing, notification and import retries; transactionally protect allocation; reconcile events after outages |
| Authentication | Secure login, OTP rate limits, MFA for privileged roles, device/session revocation and recovery |
| Authorization | Deny by default; enforce role, property and record-level scope on server and exports; test every sensitive operation |
| Multi-tenancy | Isolate records, files, caches, jobs and analytics by organization; automated cross-tenant negative tests |
| Privacy | Minimize collection, private documents, encrypted transport/storage, retention schedules, consent/legal basis, user access/correction and deletion workflows |
| Audit | Actor, time, action, scope, reason and safe before/after fields; protect logs from routine edits; no secrets in logs |
| Backup/DR | Automated encrypted backups and restore drills; provisional RPO 1 hour, RTO 4 hours subject to cost and recovery testing |
| Payment security | Authorized gateway; signed callbacks, reconciliation and no raw card storage; avoid custody of funds |
| Offline | Authorized encrypted limited cache, expiry, queued noncritical writes, conflict review; stale passes not silently accepted; safe manual emergency fallback |
| Observability | Monitor availability, errors, job backlog, payment mismatch, audit anomalies; alerts and incident ownership |
| Accessibility | WCAG 2.2 AA target; keyboard, screen reader, contrast, mobile and language tests |
| Portability | Scoped CSV/Excel/PDF export, documented account closure and contractual data retention |

India DPDP Act/Rules: 2025 rules have phased commencement [R16]; obtain counsel for applicable dates, notices, children's data, verified guardian consent where required, processor contracts, rights, security and breach response. Avoid unnecessary Aadhaar collection; use authorized verification only. Check GST/invoicing, payment regulations, local police verification, hostel licensing, fire safety, food safety and anti-ragging/safeguarding obligations by state and institution. No claim of legal compliance is made. International expansion requires separate jurisdiction review. Institutional safety requires documented escalation and emergency manual processes; software is not an emergency service.

## 14. Product development roadmap

Phase 0 discovery (2–3 weeks hypothesis): 15 design partners, competitor demos, representative registers, price interviews and legal review. Confirm launch segment and requirements before implementation. Phase estimates below are planning placeholders for a small experienced team, not commitments.

| Release | Requirements | Dependency / value / complexity | Exit gate |
|---|---|---|---|
| Phase 1 commercial MVP (12–16 weeks hypothesis) | FR-01–17 | Identity/scope → property/bed → resident/import → billing/payments → ledger/settlement → portal/dashboard; very high value, medium/high effort | Full billing cycle and checkout without parallel spreadsheet; payment/tenant isolation tests; pilot support ready |
| Phase 2 advanced operations (12–20 additional weeks hypothesis) | FR-18–35 | Core records and permissions before attendance/leave; guardian verification before approvals; enrollment and safety readiness; high value, medium/high effort | Institutional safety and privacy review; offline tests; role workflows validated |
| Phase 3 differentiation and expansion | FR-36–38 | Reliable history before forecasting; enterprise demand before SSO/report customization; medium/high value and effort | Measured demand, adoption and accurate analytics |
| Future | FR-39–41 | Marketplace supply, vendor agreements, privacy/legal and cost reviews; conditional value, high effort | Separate business case and approval |

Institutional-first alternative: move FR-18–23 and necessary health/safeguarding, offline fallback and academic workflows into first-release scope; re-estimate, do not release minors into incomplete processes. Individual feature priority and complexity are in section 8. MVP scope may be too broad for a small team; split internal alpha and paid pilot, but keep financial integrity, permissions and exports mandatory. No implementation is authorized.

## 15. Product success metrics

All values are proposed targets or hypotheses; baseline during pilots, review monthly unless noted.

| KPI | Definition | Proposed target |
|---|---|---|
| Acquisition | Qualified leads and paid conversion / completed trials | 20% trial conversion hypothesis |
| Onboarding | Median time from registration to configured small property | <30 minutes excluding import/verification |
| Resident onboarding | Median staff entry time | <3 minutes excluding external checks |
| Adoption | Weekly active operational staff / invited staff | ≥80% pilot hypothesis |
| Resident engagement | Monthly active residents / active residents | ≥60% hypothesis; avoid forced surveillance |
| Occupancy | Occupied bed nights / sellable bed nights; report physical capacity separately | Accurate reconciliation; zero double allocation |
| Fee collection | Amount collected by due date / amount due, excluding deposits | Improve against each property's baseline |
| Payment efficiency | Median offline posting time; unresolved discrepancies | <30 seconds; zero unexplained discrepancies |
| Operational savings | Baseline vs pilot task time per billing/attendance cycle | 30–50% improvement hypothesis |
| Maintenance | Median resolution time and SLA compliance; reopen rate | Improve baseline; submission <1 minute |
| Satisfaction | Resident and staff CSAT separately | >4/5 target |
| Retention | Monthly paid logos lost / opening paid logos | <3% hypothesis |
| Revenue | MRR, ARR, net revenue retention, gross margin | Set growth targets after pilot; avoid unsupported forecast |
| Reliability | Monthly uptime and native crash-free sessions | 99.9% and >99.5% respectively |

Instrumentation must be privacy-preserving; do not use sensitive student behavior for marketing. Pilot mix: 4 small PGs, 4 medium hostels, 2 multi-property operators, 3 colleges and 2 schools (institutional pilots gated by readiness). Capture baseline time, collection and complaint metrics, then compare after at least one full billing cycle.

## 16. Risks, dependencies, and mitigation

| Risk / dependency | Impact | Mitigation / owner proposal |
|---|---|---|
| Low-priced competition | High | Validate willingness to pay and measurable value; product/sales |
| Spreadsheet switching resistance | High | Guided migration, reconcile balances; onboarding |
| Scope and procurement delays | High | Phase gates and commercial-first option; management |
| Payment mistakes/provider outage | Critical | Idempotency, reconciliation, manual authorized payment record; finance/engineering |
| Cross-tenant leakage | Critical | Scoped authorization, security testing, incident plan; security |
| Child welfare failures | Critical | Guardian controls, restricted data, escalation and legal review; institution/legal |
| Low technical proficiency | High | Usability testing, language support, training; design/support |
| Connectivity | High | Offline essential records and manual fallback; operations |
| Notification cost/delivery | Medium | Quotas, delivery logs, consent and fallback; operations |
| KYC/e-sign/ERP dependency | High | Authorized providers, contractual terms, retry and manual fallback; partnerships |
| Support cost and churn | High | Track unit economics and time-to-value; customer success |
| Data loss | Critical | Restore drills and tested backups; engineering |
| Regulatory variation | High | State/type-specific policy review; legal |
| Inaccurate market sizing | High | Primary research, bottom-up sizing; product strategy |

## 17. Final recommendations

Approve discovery before scope. Recommended commercial-first strategy: onboard PG/private hostel design partners, validate the complete lifecycle, then expand institutional features with safety gates. Must-haves: bed integrity, resident onboarding/import, recurring billing, reconciliation, deposit settlement, complaints, role permissions, resident portal, audit and export. Focus on trustworthy financial records, low-friction operations, reliable mobile experience and customer support. Avoid marketplace, full payroll/ERP, hardware and AI without a separate demand case.

| Management decision required | Options / open question |
|---|---|
| Launch segment | Commercial first vs institutional first; do existing institutional relationships change acquisition cost? |
| Geography | India-first; pilot cities and languages still undecided |
| Pricing | Tiered vs per-bed vs flat; validate provider costs and willingness to pay |
| App strategy | Responsive web first vs native at launch; test actual staff connectivity/device needs |
| Payments | Gateway partner, fee payer, settlement and offline policy |
| Safety and privacy | Guardian policies, age rules, local verification, retention, safeguarding ownership |
| Scope and staffing | Approve FR list, phase boundaries, budget, team and realistic schedule |
| Service model | Onboarding support, escalation hours, SLA, trial and renewal terms |
| Success gates | Agree pilot baselines and measurable release criteria |

Open research: exact competitor contractual prices and plan restrictions, native app parity, independent reviews for smaller vendors, actual offline capabilities, accounting export depth, institutional procurement and compliance, reliable nationwide operator count, and support economics. Obtain demos and written quotations; interview managers and residents separately. No proposed price, feature or launch order is approved. This document does not initiate development.

## 18. Research references

Public sources selectively refreshed 26 November 2026; prior research links retained for verification. Vendor claims establish advertised capabilities, not tested results. Secondary directories may have stale or vendor-supplied information. Review samples are not representative surveys.

- **R1** RentOk official: https://rentok.com/ ; manager listing: https://play.google.com/store/apps/details?id=net.eazypg.eazypgmanager
- **R2** RentOk tenant reviews (historical review observations): https://apps.apple.com/in/app/rentok-tenant-app/id1498355410?platform=iphone&see-all=reviews
- **R3** SpaceBasic official and role apps: https://www.spacebasic.com/ ; https://www.spacebasic.com/hostel-management-system/apps
- **R4** SpaceBasic secondary pricing/features and hospitality review comparison: https://www.softwareadvice.com/product/524299-SpaceBasic/
- **R5** SpaceBasic iOS listing: https://apps.apple.com/in/app/spacebasic/id1217386342
- **R6** HostelBuddy: https://www.hostelbuddy.in/ ; https://www.hostelbuddy.in/price
- **R7** My PG Manager: https://mypgmanager.com/features ; https://mypgmanager.com/pricing
- **R8** TrackMyPG conflicting official pages: https://trackmypg.com/ ; https://trackmypg.com/pricing
- **R9** Stayqa: https://www.stayqa.com/
- **R10** StarRez: https://www.starrez.com/ ; https://its.cmc.edu/solutions/platforms/starrez.html ; historical review source https://www.capterra.in/software/159606/starrez
- **R11** eRezLife: https://erezlife.com/ ; https://erezlife.com/residence-life/
- **R12** HostelMate: https://hostelmate.co/ ; https://www.capterra.com/p/10026918/Hostel-Mate/ ; https://www.capterra.com/p/10026918/Hostel-Mate/pricing/
- **R13** Cloudbeds and adjacent review directory: https://www.cloudbeds.com/ ; https://www.capterra.com/hostel-management-software/ ; https://beds24.com/ ; https://bananadesk.com/
- **R14** HostelMate vendor-authored cost comparison (not independent): https://hostelmate.co/learn/hostel-software-cost
- **R15** Government education indicators (prior research): https://www.pib.gov.in/Pressreleaseshare.aspx?PRID=1999713&lang=2&reg=48 ; https://sansad.in/getFile/loksabhaquestions/annex/185/AU1270_QRrnVq.pdf?source=pqals . AISHE enrolment series: 2014–15 3.42 crore; 2020–21 4.14 crore; 2021–22 4.33 crore; 2022–23 provisional 4.46 crore. Not a hostel-specific market estimate; recheck publication before external use.
- **R16** DPDP Rules 2025 (prior research official reference): https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf
- **R17** Accessibility standard: https://www.w3.org/TR/WCAG22/

**Research limitations:** No primary interviews, authenticated comparative UI testing, procurement quotes or full independent review audit. Individual historical complaints and some earlier sources were not independently refreshed; unsupported cells remain unknown. Feature requirements are grouped into delivery capabilities rather than exhaustive individual screen stories. Management must validate assumptions and commission legal review before approving development.
