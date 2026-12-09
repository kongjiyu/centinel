# Centinel Static Testing Module presentation script

**Rehearsal target** 8 minutes, including a 3-minute team demo across slides 8–10. Assign Presenter A to the opening and setup, Presenter B to the method and finding, and Presenter C to the report and discussion.

## Slide 1 · Centinel Static Testing Module · 0:20

**Presenter A**

“Good morning. This is the Centinel Static Testing Module. We’ll use one Sample Shop checkout requirement to show how it connects a written rule to the reviewed source, a saved finding and a report.”

## Slide 2 · Presentation Outline · 0:15

**Presenter A**

“We’ll explain the review problem and the method, walk through a saved Code Check, then discuss what the evaluation showed against the four research objectives.”

## Slide 3 · Study Background · 0:30

**Presenter A**

“Static testing examines requirements and code before the software runs. That gives teams a chance to find a mismatch early. In a small team, the person writing a feature may also have to review it and document the result. Clear evidence helps the team decide what to fix first.”

## Slide 4 · Problem Statement · 0:35

**Presenter A**

“Reviewers need time to match requirements to the code and record why each finding matters. The result can vary with who performs the review. Findings, decisions and reports are often kept in separate tools. Centinel addresses the need to keep that evidence together.” [Pass to Presenter B.]

## Slide 5 · Methodology · 0:30

**Presenter B**

“A Code Check starts with selected source files and written requirements. Centinel records the versions it reviewed. When a finding concerns a requirement, its source citation lets the reviewer compare the original code excerpt with the written rule.”

## Slide 6 · Review Workflow · 0:30

**Presenter B**

“Centinel validates evidence against the reviewed source, prioritises findings by risk and shows where review work remains unverified. The report belongs to the selected saved Review. The proposed framework includes human approval. In the implemented workflow, the reviewer inspects the evidence and decides what action to take.”

## Slide 7 · Sample Shop · 0:30

**Presenter B**

“We use the Sample Shop checkout. REQ-3 requires a whole-number quantity from one to ten and says the server must reject any other value before it saves an order. We will follow that single requirement through the demo.”

## Slide 8 · Code Check Setup · 0:40

**Presenter A · Team demo**

[Open Centinel and show the original Sample Shop project or New Check.]

“Here are the inputs for the Code Check: the Sample Shop source and the attached requirements document. We chose Code mode. The saved Check lets us inspect the exact source version that was reviewed.”

## Slide 9 · Live Demo · 1:20

**Presenter B · Team demo**

[Open the selected original Sample Shop Check and expand the quantity finding.]

“At line 65 of `server.js`, the original path converts the quantity and adds it without applying the bounds. Here is REQ-3 beside the original code excerpt. This coverage notice tells us what remained unverified.” [Pause on both pieces of evidence. Pass to Presenter C.]

## Slide 10 · Evidence · 1:00

**Presenter C · Team demo**

[Open the selected Review export. Show coverage on page 1 and the finding on page 10. Return to Canva for the chart.]

“The report retains the same finding and source location. In a separate fixture check, the original accepted all five inputs. The corrected fixture accepted 1 and 10 and rejected 0, 11 and 1.5. The Windows static retest of the corrected source remained inconclusive.”

If the app is unavailable or the Review runs long, show the saved Check capture and the prepared PDF. Point out the source location and coverage notice in the recorded result.

## Slide 11 · Discussion · 0:50

**Presenter C**

“RO1 investigated limitations in static testing, code review and QA management tools for small teams. The tools studied addressed different parts of the review.

“RO2 identified what a requirement-to-code check needs. The written rule and versioned source supported the Sample Shop finding.

“RO3 developed the module to prioritise findings, link them to evidence and generate review artifacts. The saved Review and PDF demonstrate this workflow.

“RO4 evaluated efficiency, consistency, traceability and documentation support. The next slide shows the timing and repeatability results.”

## Slide 12 · Evaluation Results · 0:35

**Presenter C**

“Five of six original-source submissions reported the same defect at line 65. One stopped before reporting it. All five saved assessments disclosed gaps, and their other findings and severity ratings varied. In the single timing comparison, both found the defect. The manual reviewer reported 5 minutes 41 seconds, and Centinel saved its result after 11 minutes 57 seconds. A broader benchmark is needed to estimate efficiency.”

## Slide 13 · Future Work · 0:20

**Presenter C**

“The next steps are a larger manual benchmark, resuming unfinished Reviews against compatible source, and testing whether intended users can interpret findings and their coverage gaps.”

## Slide 14 · Thank You · 0:05

**Presenter C**

“Thank you. We’re happy to take questions.”

## Rehearsal evidence

- [Editable Canva presentation](https://www.canva.com/design/DAHdEelRJyo/5bbkYE1MafPOK-N1FWuaiA/edit)
- [FYP II report, Chapters 5 and 6](https://docs.google.com/document/d/1rGmBf5mqC54E2KGeUPzbdWZ9tvy0-s_4UN3kamxl3eI/edit?tab=t.z9hn3edr10zm)
- [Windows validation and evaluation record](FYP_STAGE_2_WINDOWS_VALIDATION_2026-12-07.md)
- [Saved Windows Check PDF, pages 1 and 10](../../evidence/windows-release/2026-12-07/release/code-check-original.pdf)
- [Saved original Check capture](../../evidence/windows-release/2026-12-07/release/reviewer-original-check-overview.png)
