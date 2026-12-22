# Case study: VAT invoicing with a lifecycle that holds

**Live.** https://vat-invoicing.vercel.app · **Code.** https://github.com/moamen-altanahy/vat-invoicing

Numbers below come from `status.json` (19 December 2026).

## The problem

An Egyptian small business issues invoices with 14% VAT, gets paid in parts, and needs to know who is overdue. The
spreadsheet version breaks in three places: VAT is rounded differently on every line, a paid invoice is edited after the
fact, and the aging report cannot be reproduced for last month-end because the payments were typed in later.

## What was built

An invoicing app with a real lifecycle: a draft can be edited and deleted; issuing assigns a number (`INV-2026-0001`) and
locks it; voiding is refused while a payment exists; payments can be partial and an overpayment is refused. VAT is 14% on
the subtotal, rounded half-up to the piaster, with amounts stored as integer piasters. The aging report runs as of any
date and ignores later payments, so a month-end report can be reproduced. Each issued invoice has a PDF with Arabic
customer names, and seeded example records print "EXAMPLE RECORD - NOT A REAL INVOICE".

## How it is put together

Node 22 with Express on Vercel, PostgreSQL, PDFKit for the PDF, a React client under `web/`, and one hardening layer for
the request id, headers, the write budget and the audit rows. Detail in `docs/ARCHITECTURE.md`; the reasoning in
`docs/DECISIONS.md`.

## The hard parts, and what was done about them

**VAT that has to agree to the piaster.** Rounding per line and summing gives a different total from rounding the
subtotal, and a float gives a third answer. The app rounds once, half-up, on integer piasters, and the unit tests pin the
boundary cases.

**A lifecycle the server enforces.** Editable drafts and locked issues are not a UI convention: the API refuses the edit,
refuses the void when a payment exists, and refuses an overpayment. The invoice number is therefore trustworthy.

**An aging report you can run for last month.** Payments dated after the as-of date are ignored, so the report shows the
book as it stood, not as it stands.

**Example data that cannot be mistaken for real.** The seeded records are flagged in the database and in the PDF, which
costs realism and removes a real liability.

## Numbers, measured

| Measure | Number | Where it came from |
| --- | --- | --- |
| Tests | 48 (38 unit, 10 end-to-end), 0 failed | CI run 50948094175, 22 December 2026 |
| Coverage | 91.03% statements, 81.48% branches, 90.56% functions | the coverage summary of that same run |
| Response time | p95 21.4 ms over 200 requests, 0 errors, 0 rate-limited | the load test in that run |

## What is deliberately not there

No accounts and no multi-user roles: one business, one book, protected by a write budget rather than a login wall. No
stored aging table. A restore drill runs (scripts/restore-drill.mjs) and its report is committed at `docs/restore-drill.json`: 5 tables and 3 rows matched after restoring a backup into a scratch database.

---

# دراسة حالة: فواتير ضريبة القيمة المضافة بدورة حياة محكمة

**النسخة الشغالة.** https://vat-invoicing.vercel.app · **الكود.** https://github.com/moamen-altanahy/vat-invoicing

الأرقام تحت من `status.json` (19 ديسمبر 2026).

## المشكلة

بيزنس مصري صغير بيصدر فواتير بضريبة 14%، وبيتحصّل على دفعات، ومحتاج يعرف مين متأخر. نسخة الشيت بتتكسر في تلات حاجات:
الضريبة بتتقرب بشكل مختلف على كل سطر، وفاتورة مدفوعة بتتعدّل بعد كده، وتقرير الأعمار مش ممكن يتكرر لآخر الشهر اللي فات
لأن الدفعات اتكتبت بعدين.

## إيه اللي اتبنى

تطبيق فواتير بدورة حياة حقيقية: المسودة بتتعدّل وتتشال؛ والإصدار بيدي رقم (`INV-2026-0001`) وبيقفلها؛ والإلغاء بيترفض
طول ما فيه دفعة؛ والدفعات ممكن تكون جزئية والزيادة بتترفض. والضريبة 14% على الإجمالي قبل الضريبة، مقرّبة half-up
بالقرش، والمبالغ متخزنة قروش كأعداد صحيحة. وتقرير الأعمار بيتشغّل بتاريخ أي يوم وبيتجاهل الدفعات اللي بعده، فتقرير آخر
الشهر يتكرر. وكل فاتورة مصدرة ليها PDF بأسماء عربية، والسجلات التجريبية بتطبع "EXAMPLE RECORD - NOT A REAL INVOICE".

## إزاي مبني

Node 22 مع Express على Vercel، وPostgreSQL، وPDFKit للـPDF، وعميل React في `web/`، وطبقة hardening واحدة للـrequest id
والهيدرز وحد الكتابة وسطور التدقيق. التفاصيل في `docs/ARCHITECTURE.md` والقرارات في `docs/DECISIONS.md`.

## أصعب الحاجات، وإيه اللي اتعمل فيها

**ضريبة لازم توافق بالقرش.** التقريب على كل سطر وجمعهم بيدي إجمالي مختلف عن تقريب الإجمالي، والـfloat بيدي إجابة
تالتة. التطبيق بيقرّب مرة واحدة half-up على قروش صحيحة، واختبارات الوحدة بتثبت حالات الحد.

**دورة حياة السيرفر بيفرضها.** مسودة بتتعدّل وفاتورة مصدرة مقفولة مش اتفاق واجهة: الـAPI بيرفض التعديل، ويرفض الإلغاء
لو فيه دفعة، ويرفض الزيادة. وعشان كده رقم الفاتورة موثوق.

**تقرير أعمار بيتشغّل على الشهر اللي فات.** الدفعات اللي بعد التاريخ بتتجاهل، فالتقرير بيعرض الدفتر زي ما كان مش زي ما
هو.

**داتا تجريبية مستحيل تتلخبط مع حقيقية.** السجلات المزروعة معلّمة في الداتابيز وفي الـPDF، وده بيكلّف واقعية وبيشيل
مسؤولية حقيقية.

## الأرقام، مقاسة

| المقياس | الرقم | مصدره |
| --- | --- | --- |
| الاختبارات | 48 (38 unit و10 end-to-end)، صفر فاشل | تشغيل CI رقم 50948094175، 22 ديسمبر 2026 |
| التغطية | 91.03% statements، 81.48% branches، 90.56% functions | ملخص التغطية لنفس التشغيل |
| زمن الاستجابة | p95 = 21.4 مللي على 200 طلب، صفر أخطاء، صفر طلب محدود | اختبار الضغط في نفس التشغيل |

## اللي مش موجود بالقصد

مفيش حسابات ولا أدوار متعددة: بيزنس واحد ودفتر واحد، محمي بحد كتابة مش بحساب دخول. مفيش جدول أعمار مخزن. مفيش اختبار
استعادة مسجل، ومفيش بيئة staging بقاعدة بيانات خاصة.

## Security and the audit log

Every successful change under `/api` writes one row to an `audit` table: the action (`METHOD /path`),
the target URL, the request id that is also returned in the `X-Request-ID` header, the client address
and the response status. `GET /api/audit?limit=50` returns the newest rows, so the claim "there is an
audit log" is something a stranger can open rather than take on trust. A refused change writes no row,
because it changed nothing, and it is captured by the error sink under the same request id.

Writes are rate limited per client; a refusal is a `429` with `Retry-After`. Request bodies are capped
at 200 KB, responses carry `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and HSTS.
A dependency audit (`npm audit`) runs in CI and its counts are published on the status page.

## Limits of this deployment

- **The interface is English only.** The case study is bilingual, the app is not: there is no Arabic
  UI yet. Saying so is the honest version of not having it.
- **No accounts and no roles.** One business, one set of books, protected by a write budget rather
  than a login wall.
- **Free tier.** No uptime SLA, cold starts add seconds, and the shared deployment quota can refuse a
  build without warning.
- **Numbers trail the build.** CI commits the measured numbers back after the build, so a deployment
  can be one build behind its own numbers; the status page names both commits.
- **Pending:** staging is a second deployment with its own database, and the restore drill is recorded
  in `docs/restore-drill.json` — read the file for the date it was actually run rather than trusting a
  sentence here.
