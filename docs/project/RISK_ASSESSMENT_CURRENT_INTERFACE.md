# Risk assessment in Centinel Checks and Project Overview

Centinel calculates a risk level for each Code Review finding from its severity and remediation priority. The Check result shows that level on the problem row. Project Overview counts the displayed problems at each level. Browser findings and incomplete coverage have their own evidence and status. [Finding normalization](../../sidecar/src/review/findings.ts) · [Check result](../../centinel/src/check/result.ts) · [Project Overview](../../centinel/src/screens/project/ProjectOverview.tsx)

## Where to see risk

1. In **New Check**, choose **Code** or **Code and browser** and start the Check. The Code Review assesses the selected sources and saves its retained findings with their evidence.
2. Open the completed result or reopen the saved Check from **Checks**. Look for the risk label beside an issue under **Found in code** or **Document Issues**. Open the issue to read the evidence and suggested fix. Within each group, the result puts the highest classified risks first and uses the title to break ties.
3. Open the project and choose **Show the whole project**. **Problems by risk** displays counts for Critical, High, Medium and Low. The overview normally uses the latest settled Code Review, preferring it over a newer active attempt. When a specific saved Review is opened in the project panel, its findings supply the Code results for that view.

[Check startup](../../centinel/src/check/runner.ts) · [Result view](../../centinel/src/screens/check/CheckScreen.tsx) · [Project panel](../../centinel/src/screens/project/ProjectSidePanel.tsx) · [Latest result selection](../../centinel/src/check/latestResult.ts) · [Selected Review](../../centinel/src/screens/project/ProjectConversationScreen.tsx)

## How Centinel calculates the level

**Severity** describes the impact of the finding. **Priority** represents how urgently to address it. The sidecar saves them as separate fields. Rule findings get an inferred priority. Model findings use a valid supplied priority when available and otherwise use the same inference. Critical severity defaults to High priority. High severity defaults to Medium priority, with High priority for categories such as security, authentication, payment or integrity. Medium and Low severity default to their matching priority. [Risk policy](../../sidecar/src/riskPolicy.ts) · [Finding normalization](../../sidecar/src/review/findings.ts) · [Review persistence](../../sidecar/src/review/supabaseRepository.ts)

| Severity | High priority | Medium priority | Low priority |
| --- | --- | --- | --- |
| Critical | Critical | Critical | High |
| High | Critical | High | Medium |
| Medium | High | Medium | Low |
| Low | Medium | Low | Low |

For example, a Medium-severity finding with High remediation priority appears as **High** risk. Informational findings have no risk level. The Check result uses the level supplied by the API when available. For an older finding with no priority, the client can derive a display level using High priority for Critical or High severity, Medium for Medium, and Low for Low. A finding with insufficient valid inputs can appear without a risk label. [Risk matrix](../../sidecar/src/riskPolicy.ts) · [Display fallback](../../centinel/src/riskPolicy.ts) · [Problem row mapping](../../centinel/src/check/result.ts)

## What the counts cover

| Evidence | How it appears |
| --- | --- |
| Open Code Review findings | Each displayed finding with a known risk adds one to its level. Document Issues follow the same rule. New, accepted and carryover findings count as open unless the displayed status is resolved. |
| Failed Browser tests | Each saved failed test is shown under **Proven in the browser**, with expected and observed behavior. The current Check assigns these rows no risk level, so they add to the problem total without adding to a risk count. |
| Stopped, skipped or unverified work | Coverage appears in the Check status, notes, or **How this was tested**. A check with zero problems can still finish with gaps. |

The compact problem icon uses the highest displayed risk. It also uses the Critical visual treatment when there are more than three High findings. This changes the summary icon while each finding retains its own level and its own count. [Open-finding filter and Browser evidence](../../centinel/src/check/result.ts) · [Effective finding status](../../centinel/src/findingStatus.ts) · [Risk counts](../../centinel/src/screens/project/ProjectOverview.tsx) · [Compact icon](../../centinel/src/components/ProblemCountIcon.tsx)

## How risk appears in exports

On a result with a completed Code Review, **Export** opens the report for that Review. The expanded Project Overview offers **Download report** for its completed Review. The report has an **Open issues by risk level** section based on its saved report snapshot. The report groups distinct issues and can show an unclassified count, so its totals can differ from the on-screen problem rows. When the Check exports a local Markdown summary instead, it prints a **Risk** line for each problem with a known level. [Check export](../../centinel/src/screens/check/CheckScreen.tsx) · [Project download](../../centinel/src/screens/project/ProjectSidePanel.tsx) · [Report summary](../../sidecar/src/report/summary.ts) · [Markdown Check summary](../../centinel/src/check/exportCheckSummary.ts)
