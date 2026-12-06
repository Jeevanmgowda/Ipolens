# IPOLENS report: final audit (Stage 5)

Date: 6 December 2026. Main file: `Thesis.tex` (template from `drive-download-20261206T020408Z-1-001`, which is unchanged; this copy has only minor edits).

## 1. Compile status

**Compiled on texlive.net (pdfLaTeX, TeX Live 2026) on 6 December 2026, with all images: 0 errors, 75 pages, 0 undefined references.** texlive.net accepts only text uploads (about 1 MB in all), so for that build each image was converted to a small JPEG wrapped in an ASCII PDF (preview quality only). The source keeps the full-resolution PNG/JPEG files; the final PDF should be built on Overleaf or a local TeX installation. Every page of the build was rendered and inspected.

What the test build turned up, now fixed:
- `\underline` inside TikZ nodes (ER diagram) → keys shown as "id (PK)".
- Collapsed `\\` row breaks in Appendices A and B.
- Wide lines from long code paths → paths set with `\nolinkurl` so they can break; the listing-gain equation is split over two lines; Table 2.1 has fixed-width columns.

16 overfull lines remain. The widest is 12pt; four are 5pt lines from the template's declaration page.

Later fixes (red-text pass):
- Title-page and certificate logos are sized by height so each opening page fits on one page.
- Student photos keep their aspect ratio.
- Level 1 DFD re-laid out to remove label overlaps; the sequence diagram is on a landscape page so its text is readable.

A static check also passed:
- Braces and environments balance in every included file.
- Every `\ref`, `\pageref` and `\eqref` points to a label.
- Every `\cite` has a `\bibitem`, and every `\bibitem` is cited.
- Every included file exists.

To compile:
1. Upload the `report/` folder to Overleaf.
2. Set the compiler to **pdfLaTeX**. The class draws the page borders with `\pdfliteral`, so XeLaTeX and LuaLaTeX won't work.
3. Set the main document to `Thesis.tex`.
4. Compile twice so that references, page numbers and the Appendix E page column resolve.

Do not apply Overleaf's AI "suggested fix" to `Thesis.tex`; the source compiles as it is.

## 2. Structure

The structure follows the template folder:
- Ch 1 Introduction
- Ch 2 Literature Review
- Ch 3 Proposed Methodology / System Design: architecture, database, DFD levels 0, 1 and 2, use case, activity and sequence diagrams, pseudocode
- Ch 4 Implementation and Experimental Setup
- Ch 5 Results, Analysis and Discussion
- `Chapter7/chapter7.tex` "Results and Discussions" prints as Ch 6 (discussion)
- `Chapter6/chapter6.tex` prints as Ch 7 (Conclusion). This order was the team's decision, so that the Conclusion comes last.
- Appendices A Abbreviations, B SDG, C Publications, D Plagiarism, and E CEP (new file `Appendix6/appendix6.tex`).

The sample `B.E_Report_Sample.pdf` was used for reference only, as instructed. Differences to decide on with the guide:

| Item | Template folder (used) | Sample PDF |
|---|---|---|
| Chapters | 7 (as above) | 8: separate System Requirement Specification, System Methodology and System Testing chapters, then an unnumbered Conclusion |
| Appendix order | A Abbrev., B SDG, C Pubs, D Plagiarism (+ E CEP added) | A Abbrev., B CEP, C SDG, D Pubs, E Plagiarism |
| Associate Head (certificate) | Dr. Narasimhamurthy MS | Dr. Shoba M |
| HOD name (certificate) | not printed | Dr. Satish Kumar T |
| Acknowledgement | Dr. Narasimha Murthy M S, Division Head | Dr. Shoba M, Cluster Head |
| Degree | B.E. (team decision) | sample text says B.Tech |

A draft System Requirement Specification chapter was written and then set aside when the instruction changed. It is in the session scratchpad and can be added if the guide wants it.

## 3. Remaining red items (printed in red as `[ ... ]`)

| Where | What is needed |
|---|---|
| Declaration page | Jeevan M's photo: save it as `StudentPhotos/student1.jpg` (photos 2-4 are in place) |
| Ch 5, Fig. 5.8 | `Chapter5/figures/pan-manager.png`: PAN manager with test PANs only |
| Ch 5, Fig. 5.9 | `Chapter5/figures/duplicate-warning.png`: duplicate-bid warning, test data only |
| Ch 5, Fig. 5.12 | `Chapter5/figures/portfolio-imported.png`: portfolio after importing a sample CSV in a test account |
| Appendix E | CEP levels are a draft, to be confirmed with the guide |

Appendices C and D are intentionally empty (headings only), as instructed.

All other red items were resolved from verified sources: CI run 47525936166 (9 Playwright tests passed, 5 Dec 2026), database counts and stored analyses (queried read-only on 6 Dec 2026), repository secrets list, project docs and code, this laptop's specs, the signed-in deployed app (DRHP analysis and Q&A screenshots), and the reference pages/Crossref record.

## 4. Claims to verify before submission

- Each literature summary is based on the paper's abstract. The team should confirm they read each paper.
- DRHP timing: 11.9-18.5 s (mean 14.5 s) is the sum of the stage timings stored with five analyses; it is not an end-to-end stopwatch measurement.
- Table 2.1 entries describe general categories from the team's review; they were not re-checked against each product.
- 32 audit findings, all addressed and M10 partly fixed: from `docs/security/AUDIT_2026-11-27.md`.
- The deployed UI shows a **"58% Better"** badge and fixed MAE figures for the ML Gain Model. They are constants in `src/services/mlListingGainModel.ts`, not measurements. The report says so, but the badge on the live site still makes an unvalidated claim. Removing it is a code follow-up.
- The project title says "Machine Learning". The learned components are the LLMs and the embedding model, used through APIs. The listing-gain estimator has fixed weights. The report states this.

## 5. Citation check

- **Used and verified:** 12 arXiv/conference works, each checked against its arXiv or proceedings page.
- **Used, from standard sources:** NIST SP 800-38D, RFC 8018, OWASP Top 10, DeMarco 1979, UN A/RES/71/313, DPDP Act 2023, SEBI ICDR 2018 (notification date and last amendment checked), SEBI IPO study 2024 (only the title is cited; no figures are quoted).
- **Synopsis references not used (unverifiable):** ScienceDirect S0378426625001207 (403), the Springer chapter 10.1007/978-3-032-27860-9_3 (behind login), Finowings, RicercaMente, EBC, IRJMETS, ResearchGate items, Technomedia, Angel One, IJIRSS, JRPS, IRE Journals, arXiv 2601.08640.

## 6. Evidence files

- `evidence/vitest-run-2026-12-06.log`
- `evidence/vitest-results-2026-12-06.json`
- `evidence/ci-run-47525936166-2026-12-05.log` (CI: 577 unit tests and 9 Playwright tests passed at 5b423da)
- Run at commit 5b423da: 60 files, 577 tests, all passed, 120.6 s.
- Screenshots in `Chapter5/figures/` were taken from https://ipolens-nu.vercel.app on 6 Dec 2026; `drhp-analysis.png` and `drhp-qa.png` while signed in (stored analysis of Travelstack Tech), the rest signed out.
- `Chapter3/figures/gitdiagram-*.png` are copied from `Downloads/diagram*.png`.
