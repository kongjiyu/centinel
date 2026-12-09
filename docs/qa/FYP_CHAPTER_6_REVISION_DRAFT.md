# FYP II Chapter 6 revision draft

This draft addresses seven open Chapter 6 comment threads, including the follow-up on Objective III. It follows the section order and figure numbers in the live FYP II tab. [Chapter 6 and its comments](https://docs.google.com/document/d/1rGmBf5mqC54E2KGeUPzbdWZ9tvy0-s_4UN3kamxl3eI/edit?tab=t.z9hn3edr10zm#heading=h.upfybxrk3bh6)

## 1. Section 6.0 Introduction

Use one short paragraph to preview the chapter’s subject. Save the assessment method and findings for Section 6.1.

> This chapter discusses the development and evaluation of the Centinel Static Testing Module. It considers the implications of the project findings and outlines directions for future work.

## 2. Section 6.1 Discussion

Open with the purpose of the discussion and how each objective will be judged.

> This section assesses the extent to which each of the four research objectives was achieved. Each assessment draws on the relevant literature, the implemented Centinel workflow, or the evaluation results from Chapter 5.

### Objective I. Investigate the limitations of existing approaches

1. **Comparison.** State that the study examined four categories for resource-constrained teams: static analysis and SAST, AI-assisted code review, QA management and traceability, and manual review.
2. **Findings.** Cite the FYP I limitations comparison and its reproduced Table 2.1 in FYP II. Explain that rule-based analysis surfaces technical violations (Figure 6.1), contextual code review depends on the supplied project context, QA management maps requirements to tests (Figure 6.2), and manual review depends on reviewer expertise, available time and consistent documentation. Atlassian already supports checking linked Jira acceptance criteria. Frame its limitation around the context available to the pull request. [FYP I proposal](https://docs.google.com/document/d/1rGmBf5mqC54E2KGeUPzbdWZ9tvy0-s_4UN3kamxl3eI/edit?tab=t.0) · [SonarSource quality gates](https://www.sonarsource.com/resources/library/integrating-quality-gates-ci-cd-pipeline/) · [Atlassian acceptance criteria](https://support.atlassian.com/rovo/docs/check-acceptance-criteria-in-a-code-review) · [TestRail reference coverage](https://support.testrail.com/hc/en-us/articles/9261705074452-Coverage-for-References-Cases-report)
3. **Design response.** Give each category its own link to the implemented response within the paragraph. For technical severity, point to the prioritised Check and scope warning (Figure 6.3). For context-dependent review, point to the selected source and attached artifacts (Figures 6.5–6.6). For requirement links, point to the written rule and frozen source excerpt displayed together (Figure 6.4). For manual review, point to the saved evidence a reviewer can inspect and the selected report they can retain (Figures 6.4 and 6.8–6.9). Close by stating that the comparison identified these design needs for the project.

### Objective II. Identify project artifacts and review context

1. **What validation needs.** Open with the analysis finding. A reviewer needs the applicable written requirement, the version of the implementation being assessed, and enough scope and call-path context to judge the relevant behaviour. Design notes, standards, checklists and a focus instruction supply additional criteria where applicable. Ground this in Chapter 2’s analysis of review context and cross-artifact links and the proposed framework in Section 3.1. [RovoDev study](https://arxiv.org/abs/2601.01129)
2. **How the finding informed the implementation.** Explain how Execute Review combines the selected repository with separately attached documents and review focus. It saves the reviewed source version and presents the evidence used for a finding. Reference the source selector and document picker in Figures 6.5–6.6 and the saved Sample Shop finding in Figure 6.7. ST-01 supports the link between the written cart-quantity rule and an exact source excerpt. The recorded Check summary and Windows requirement counts limit the conclusion to finding-level traceability.

### Objective III. Show the design and implemented capabilities

Begin with the workflow that connects the Chapter 4 design to the Chapter 5 implementation. A user selects project source and documents, Execute Review records the reviewed versions and assesses the scoped code, and the saved result presents findings and coverage for human inspection. Then give each capability its own short paragraph with an in-text figure reference.

| Capability | Figure and explanation |
| --- | --- |
| Issue prioritization | Figure 6.3 shows how a reviewer sees the severity and coverage warning in the app. Figure 6.10 shows the severity breakdown carried into the report. |
| Requirement-to-code traceability | Figure 6.7 shows how the saved finding pairs the written quantity rule with the cited original source excerpt. Explain what a reviewer can verify from that pair. |
| Review artifact generation | Figures 6.8–6.9 show the report action and the resulting saved finding. Cite the export retest separately for preservation of the attachment coverage warning. |

The GitHub release is useful for dating which changes shipped in the Windows preview. The figures and saved test records support the capability claims. The release notes explicitly retain the pending desktop retests. [Centinel Windows preview v0.3.2](https://github.com/kongjiyu/centinel/releases/tag/v0.3.2) · [Test case and release crosswalk](FYP_TEST_CASE_ID_CROSSWALK.md)

### Objective IV. State the evaluation outcome and simplify Table 6.1

Keep the test cases, figures and measured results in the discussion. The matched Sample Shop comparison recorded 5m41s for manual review and 11m57s for Centinel. Both found the declared defect. The manual timing was self-reported, the Centinel Check covered more files, and the saved result disclosed gaps. Five of six original-source submissions found the same REQ-3 issue at `server.js:65`. One stopped before it appeared, and severity and other findings varied. These observations support repeatability for one finding. A general efficiency gain remains unverified. Cite the observed trace and export as the evidence for the other two qualities. [Windows validation and Objective IV evidence](FYP_STAGE_2_WINDOWS_VALIDATION_2026-12-07.md)

| Quality | Proposed assessment | Proposed App Implementation text |
| --- | --- | --- |
| Review efficiency | Gain unverified | The app records elapsed review time and brings the findings and their evidence into one result. |
| Review consistency | Repeatability observed for the scoped finding | The app preserves findings, source locations and coverage so reviewers can compare outcomes across runs. |
| Requirement-to-code traceability | Demonstrated at finding level | The app displays the applicable written rule alongside the cited source excerpt. |
| Review documentation support | Demonstrated for the selected export | The app exports the selected saved Review with its findings, severity summary and coverage disclosures. |

## 3. Section 6.2 Future Work

Retain the three topics in the chapter and tie each to a specific outstanding question. Benchmark matched manual and Centinel tasks across more reviewers and repositories, including wait time and finding quality. Verify how a stopped Review resumes with compatible frozen inputs and preserves its saved evidence. Use observed tasks and human Google Forms feedback to assess whether intended users can interpret scope, trace a finding and export the result. The packaged Stop acceptance and human questionnaire conclusions depend on their respective evidence. [Windows validation](FYP_STAGE_2_WINDOWS_VALIDATION_2026-12-07.md) · [Public release status](https://github.com/kongjiyu/centinel/releases/tag/v0.3.2)

## 4. Section 6.3 Summary

Write this after the preceding sections settle. Use the following as provisional wording.

> The study identified gaps across existing review approaches and used them to design a workflow that brings written requirements, cited code, prioritised findings and a saved report together. The Sample Shop evaluation demonstrated finding-level traceability, saved report generation and repeatability for one requirement-related defect. The manual review was faster in the single timed comparison, and the repeated Centinel results disclosed coverage gaps. Further benchmarking and evaluation with intended users are needed to determine how well these results generalise.

During the live edit, verify each figure callout against its caption, read back the revised passages and close each thread once its requested change is visible. The draft stage leaves the live Google Doc and comments untouched.
